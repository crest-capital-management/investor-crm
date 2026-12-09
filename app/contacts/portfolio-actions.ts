"use server";

import { logActivitySafe } from "@/lib/activity";
import { canModifyOwn, NOT_YOURS_ERROR, withCanModify } from "@/lib/attribution";
import { canSeeContact, CONTACT_NOT_FOUND } from "@/lib/access";
import { requireActionAuth, type Principal } from "@/lib/auth";
import { dbAs } from "@/lib/db";
import { encryptField, encryptJson } from "@/lib/encryption";
import { withDecryptedAnalysis } from "@/lib/pii";
import { analyzePortfolioUpdate, PDF_NOT_SUPPORTED, portfolioFileKind } from "@/lib/portfolio-analysis";
import { loadAiAbout } from "@/lib/ai-context";
import {
  MAX_PORTFOLIO_FILE_BYTES,
  PORTFOLIO_UPDATE_COLUMNS,
  type PortfolioAnalysis,
  type PortfolioUpdate,
} from "@/lib/portfolio-types";
import {
  createPortfolioUploadTarget,
  downloadPortfolioFile,
  removePortfolioFile,
  uploadPortfolioFile,
} from "@/lib/storage";
import { hasInvalidId, INVALID_ID_ERROR } from "@/lib/validate";
import { takeLimit } from "@/lib/rate-limit";

const MAX_PASTED_CHARS = 100_000;
async function findContact(principal: Principal, id: string): Promise<{ id: string } | null> {
  try {
    return await dbAs(principal).maybeOne<{ id: string }>("select id from public.contacts where id = $1", [id]);
  } catch {
    return null;
  }
}

/** Step 1: checks the file and returns the address the browser uploads it to (the CRM's /api/uploads route). */
export async function preparePortfolioUpload(
  contactId: string,
  filename: string,
  size: number,
): Promise<{ path: string; uploadUrl: string } | { error: string }> {
  const { error: authError, principal } = await requireActionAuth();
  if (authError) return { error: "Unauthorized" };
  if (hasInvalidId(contactId)) return { error: INVALID_ID_ERROR };
  // A contact this person can't see is "not found" (lib/access.ts).
  if (!(await canSeeContact(principal, contactId).catch(() => false))) return { error: CONTACT_NOT_FOUND };
  const limited = await takeLimit("upload", principal.id);
  if (limited) return { error: limited.message };

  if (!size) return { error: "No file selected." };
  if (size > MAX_PORTFOLIO_FILE_BYTES) return { error: "File is too large. Please choose a file under 15MB." };
  const kind = portfolioFileKind(filename, null);
  if (kind === "pdf") return { error: PDF_NOT_SUPPORTED };
  if (!kind || kind === "text") return { error: "Please choose an Excel (.xlsx) or CSV file, or paste the text." };

  const contact = await findContact(principal, contactId.trim());
  if (!contact) return { error: "The contact could not be found." };

  try {
    return await createPortfolioUploadTarget(contact.id, filename);
  } catch (err: unknown) {
    return { error: err instanceof Error ? err.message : "Could not prepare the upload." };
  }
}

/** Step 2: the file is in storage; records it as an update waiting for analysis. */
export async function createPortfolioUpdate(
  contactId: string,
  path: string,
  fileName: string,
  mimeType: string,
  size: number,
): Promise<{ id: string } | { error: string }> {
  const { error: authError, principal } = await requireActionAuth();
  if (authError) return { error: "Unauthorized" };
  if (hasInvalidId(contactId)) return { error: INVALID_ID_ERROR };
  // A contact this person can't see is "not found" (lib/access.ts).
  if (!(await canSeeContact(principal, contactId).catch(() => false))) return { error: CONTACT_NOT_FOUND };

  const id = contactId.trim();
  if (!path.startsWith(`${id}/`) || path.includes("..")) return { error: "That file isn't available for this contact." };

  try {
    const data = await dbAs(principal).one<{ id: string }>(
      `insert into public.portfolio_updates (contact_id, file_path, file_name, mime_type, size_bytes, source, created_by)
       values ($1, $2, $3, $4, $5, 'file', $6)
       returning id`,
      [id, encryptField(path), encryptField(fileName), mimeType || null, size, principal.id],
    );
    await logActivitySafe(principal.id, { action: "portfolio.create", entityType: "portfolio", entityId: data.id, contactId: id });
    return { id: data.id };
  } catch {
    return { error: "The update could not be saved." };
  }
}

/** Saves pasted text as a text attachment. Analysis is a separate call, like for files. */
export async function createPortfolioUpdateFromText(
  contactId: string,
  text: string,
  title: string,
): Promise<{ id: string } | { error: string }> {
  const { error: authError, principal } = await requireActionAuth();
  if (authError) return { error: "Unauthorized" };
  if (hasInvalidId(contactId)) return { error: INVALID_ID_ERROR };
  // A contact this person can't see is "not found" (lib/access.ts).
  if (!(await canSeeContact(principal, contactId).catch(() => false))) return { error: CONTACT_NOT_FOUND };
  const limited = await takeLimit("upload", principal.id);
  if (limited) return { error: limited.message };

  const id = contactId.trim();
  const body = text.trim();
  if (!body) return { error: "Paste the update text first." };
  if (body.length > MAX_PASTED_CHARS) return { error: "That text is too long. Please paste under 100,000 characters." };

  const contact = await findContact(principal, id);
  if (!contact) return { error: "The contact could not be found." };

  const cleanTitle = title.trim().slice(0, 80);
  const fileName = `${(cleanTitle || "Pasted update").replace(/[^a-zA-Z0-9._ -]/g, "_")}.txt`;
  const path = `${id}/${Date.now()}-pasted.txt`;
  try {
    await uploadPortfolioFile(path, Buffer.from(body, "utf8"), "text/plain");
  } catch (err: unknown) {
    return { error: err instanceof Error ? err.message : "The update could not be saved." };
  }

  try {
    const data = await dbAs(principal).one<{ id: string }>(
      `insert into public.portfolio_updates (contact_id, title, file_path, file_name, mime_type, size_bytes, source, created_by)
       values ($1, $2, $3, $4, 'text/plain', $5, 'paste', $6)
       returning id`,
      [id, encryptField(cleanTitle || null), encryptField(path), encryptField(fileName), Buffer.byteLength(body, "utf8"), principal.id],
    );
    await logActivitySafe(principal.id, { action: "portfolio.create", entityType: "portfolio", entityId: data.id, contactId: id });
    return { id: data.id };
  } catch {
    await removePortfolioFile(path);
    return { error: "The update could not be saved." };
  }
}

/**
 * Reads the stored file with AI and saves the analysis. The previous analysed
 * update for the same contact (the one just before this in time) is used for
 * the "change versus previous" comparison.
 */
export async function analyzePortfolioUpdateById(
  updateId: string,
): Promise<{ update: PortfolioUpdate } | { error: string }> {
  const { error: authError, principal } = await requireActionAuth();
  if (authError) return { error: "Unauthorized" };
  if (hasInvalidId(updateId)) return { error: INVALID_ID_ERROR };
  const limited = await takeLimit("ai", principal.id);
  if (limited) return { error: limited.message };

  type UpdateRow = { id: string; contact_id: string; file_path: string; file_name: string; mime_type: string | null; created_at: string };
  let row: UpdateRow | null;
  try {
    row = await dbAs(principal).maybeOne<UpdateRow>(
      `select id, contact_id, file_path, file_name, mime_type, created_at
         from public.portfolio_updates
        where id = $1 and deleted_at is null`,
      [updateId],
    );
  } catch {
    row = null;
  }
  // An update of a contact this person can't see is "not found" (lib/access.ts).
  if (!row || !(await canSeeContact(principal, row.contact_id).catch(() => false))) {
    return { error: "The update could not be found." };
  }

  let previousRow: { analysis: PortfolioAnalysis | null; title: string | null; file_name: string; created_at: string } | null;
  try {
    previousRow = await dbAs(principal)
      .maybeOne<{ analysis: PortfolioAnalysis | null; title: string | null; file_name: string; created_at: string }>(
        `select analysis, title, file_name, created_at
           from public.portfolio_updates
          where contact_id = $1 and analysis_status = 'done' and deleted_at is null and created_at < $2
          order by created_at desc
          limit 1`,
        [row.contact_id, row.created_at],
      )
      .then((found) => found && withDecryptedAnalysis(found));
  } catch {
    previousRow = null;
  }

  let analysis: PortfolioAnalysis | null = null;
  let failure: string | null = null;
  try {
    const buffer = await downloadPortfolioFile(row.file_path);
    analysis = await analyzePortfolioUpdate({
      buffer,
      fileName: row.file_name,
      mimeType: row.mime_type,
      previousAnalysis: previousRow?.analysis ?? null,
      previousLabel: previousRow ? (previousRow.title ?? previousRow.file_name) : null,
      about: await loadAiAbout(row.contact_id),
    });
  } catch (err: unknown) {
    failure = err instanceof Error ? err.message : "The analysis failed.";
  }

  let saved: PortfolioUpdate;
  try {
    // Stored encrypted, as a JSON string inside the jsonb column.
    saved = analysis
      ? await dbAs(principal).one<PortfolioUpdate>(
          `update public.portfolio_updates
              set analysis = to_jsonb($2::text), analysis_status = 'done', analysis_error = null, as_of_date = $3
            where id = $1
            returning ${PORTFOLIO_UPDATE_COLUMNS}`,
          [row.id, encryptJson(analysis), asOfDate(analysis.aum.as_of)],
        )
      : await dbAs(principal).one<PortfolioUpdate>(
          `update public.portfolio_updates
              set analysis_status = 'failed', analysis_error = $2
            where id = $1
            returning ${PORTFOLIO_UPDATE_COLUMNS}`,
          [row.id, failure],
        );
  } catch {
    return { error: "The analysis could not be saved." };
  }
  if (failure) return { error: failure };
  return { update: withDecryptedAnalysis(saved) };
}

function asOfDate(value: string | null): string | null {
  return value && /^\d{4}-\d{2}-\d{2}$/.test(value) ? value : null;
}

export async function deletePortfolioUpdate(updateId: string): Promise<{ success: true } | { error: string }> {
  const { error: authError, principal } = await requireActionAuth();
  if (authError) return { error: "Unauthorized" };
  if (hasInvalidId(updateId)) return { error: INVALID_ID_ERROR };

  let update: { contact_id: string; created_by: string | null } | null;
  try {
    update = await dbAs(principal).maybeOne<{ contact_id: string; created_by: string | null }>(
      "select contact_id, created_by from public.portfolio_updates where id = $1 and deleted_at is null",
      [updateId],
    );
  } catch {
    return { error: "The update could not be deleted." };
  }
  // An update of a contact this person can't see is "not found" (lib/access.ts).
  if (!update || !(await canSeeContact(principal, update.contact_id).catch(() => false))) {
    return { error: "The update could not be found." };
  }
  // Users may delete only updates they added; admins and super admins any.
  if (!canModifyOwn(principal, update.created_by)) return { error: NOT_YOURS_ERROR };
  try {
    await dbAs(principal).execute("update public.portfolio_updates set deleted_at = $2 where id = $1", [updateId, new Date().toISOString()]);
  } catch {
    return { error: "The update could not be deleted." };
  }
  await logActivitySafe(principal.id, {
    action: "portfolio.delete",
    entityType: "portfolio",
    entityId: updateId,
    contactId: update.contact_id,
  });
  return { success: true };
}

/** The contact's current updates, so the page can pick up an analysis that finished in the background. */
export async function listPortfolioUpdates(
  contactId: string,
): Promise<{ updates: PortfolioUpdate[] } | { error: string }> {
  const { error: authError, principal } = await requireActionAuth();
  if (authError) return { error: "Unauthorized" };
  if (hasInvalidId(contactId)) return { error: INVALID_ID_ERROR };
  // A contact this person can't see is "not found" (lib/access.ts).
  if (!(await canSeeContact(principal, contactId).catch(() => false))) return { error: CONTACT_NOT_FOUND };

  try {
    const updates = await dbAs(principal).query<PortfolioUpdate>(
      `select ${PORTFOLIO_UPDATE_COLUMNS}
         from public.portfolio_updates
        where contact_id = $1 and deleted_at is null
        order by created_at desc`,
      [contactId.trim()],
    );
    return { updates: withPortfolioCanModify(updates.map(withDecryptedAnalysis), principal) };
  } catch {
    return { error: "Portfolio updates could not be loaded." };
  }
}

/** Adds who-may-delete to each update, for the signed-in person (the delete action checks again). */
function withPortfolioCanModify(updates: PortfolioUpdate[], principal: Principal): PortfolioUpdate[] {
  return withCanModify(updates.map((u) => ({ ...u, created_by: u.created_by ?? null })), principal);
}
