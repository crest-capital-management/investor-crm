"use server";

import { revalidatePath } from "next/cache";
import { logActivitySafe } from "@/lib/activity";
import { requireActionAuth, requireActionRole } from "@/lib/auth";
import { minRole } from "@/lib/permissions";
import { db } from "@/lib/db";
import {
  fetchWhatsAppMessageTemplates,
  isTemplateMediaHeaderFormat,
  type MetaMessageTemplate,
  type TemplateMediaHeaderFormat,
} from "@/lib/whatsapp";
import { hasInvalidId, INVALID_ID_ERROR } from "@/lib/validate";

export type TemplateCategory = "MARKETING" | "UTILITY" | "AUTHENTICATION";

export interface TemplateData {
  id: string;
  name: string;
  meta_template_id?: string | null;
  variables: Record<string, string>;
  category: TemplateCategory | string | null;
  body_text: string;
  approved_at?: string | null;
  created_at: string;
  deleted_at?: string | null;
}

export interface CreateTemplateInput {
  name: string;
  category: TemplateCategory;
  body_text: string;
  variables: Record<string, string>;
}

export interface UpdateTemplateInput {
  name: string;
  category: TemplateCategory;
  body_text: string;
  variables: Record<string, string>;
}

const TEMPLATE_NAME_REGEX = /^[a-z0-9_]+$/;

function validateTemplateInput(data: {
  name: string;
  category: string;
  body_text: string;
}): string | null {
  const name = (data.name ?? "").trim();
  if (!name) {
    return "Template name is required.";
  }

  if (!TEMPLATE_NAME_REGEX.test(name)) {
    return "Template name must contain only lowercase letters, numbers, and underscores (e.g. quarterly_update_2026).";
  }

  if (name.length > 512) {
    return "Template name must be 512 characters or fewer.";
  }

  const validCategories: TemplateCategory[] = [
    "MARKETING",
    "UTILITY",
    "AUTHENTICATION",
  ];
  if (!validCategories.includes(data.category as TemplateCategory)) {
    return "Please select a valid category (MARKETING, UTILITY, or AUTHENTICATION).";
  }

  const bodyText = (data.body_text ?? "").trim();
  if (!bodyText) {
    return "Body text is required.";
  }

  return null;
}

export async function createTemplate(data: CreateTemplateInput) {
  const { error: authError, principal } = await requireActionRole(minRole("templates.manage"));
  if (authError) {
    return { error: "Unauthorized" };
  }

  const validationError = validateTemplateInput(data);
  if (validationError) {
    return { error: validationError };
  }

  const normalizedName = data.name.trim().toLowerCase();
  const normalizedBody = data.body_text.trim();
  const variables = data.variables && typeof data.variables === "object" ? data.variables : {};

  let inserted: { id: string };
  try {
    inserted = await db.one<{ id: string }>(
      `insert into public.templates (name, category, body_text, variables, meta_template_id, approved_at, created_by)
       values ($1, $2, $3, $4::jsonb, null, null, $5)
       returning id`,
      [normalizedName, data.category, normalizedBody, JSON.stringify(variables), principal.id],
    );
  } catch (error) {
    console.error("Failed to create template.", error instanceof Error ? error.message : error);
    return { error: "Failed to create template." };
  }

  await logActivitySafe(principal.id, { action: "template.create", entityType: "template", entityId: inserted.id, contactId: null, details: { name: normalizedName } });
  revalidatePath("/templates");
  return { success: true, id: inserted.id };
}

export async function updateTemplate(id: string, data: UpdateTemplateInput) {
  const { error: authError, principal } = await requireActionRole(minRole("templates.manage"));
  if (authError) {
    return { error: "Unauthorized" };
  }
  if (hasInvalidId(id)) return { error: INVALID_ID_ERROR };

  if (!id) {
    return { error: "Template ID is required." };
  }

  const validationError = validateTemplateInput(data);
  if (validationError) {
    return { error: validationError };
  }

  const normalizedName = data.name.trim().toLowerCase();
  const normalizedBody = data.body_text.trim();
  const variables = data.variables && typeof data.variables === "object" ? data.variables : {};

  // Verify template exists and is not deleted
  let existing: { id: string; meta_template_id: string | null } | null;
  try {
    existing = await db.maybeOne<{ id: string; meta_template_id: string | null }>(
      `select id, meta_template_id from public.templates where id = $1 and deleted_at is null`,
      [id],
    );
  } catch {
    existing = null;
  }

  if (!existing) {
    return { error: "Template not found." };
  }

  // The text Meta approved is what gets sent, so it must not drift in the CRM.
  if (existing.meta_template_id) {
    return {
      error:
        "This template comes from Meta. Edit it in WhatsApp Manager, then click \"Sync from Meta\".",
    };
  }

  try {
    await db.execute(
      `update public.templates
       set name = $1, category = $2, body_text = $3, variables = $4::jsonb
       where id = $5`,
      [normalizedName, data.category, normalizedBody, JSON.stringify(variables), id],
    );
  } catch (error) {
    console.error("Failed to update template.", error instanceof Error ? error.message : error);
    return { error: "Failed to update template." };
  }

  await logActivitySafe(principal.id, { action: "template.update", entityType: "template", entityId: id, contactId: null });
  revalidatePath("/templates");
  revalidatePath(`/templates/${id}`);
  return { success: true };
}

export async function deleteTemplate(id: string) {
  const { error: authError, principal } = await requireActionRole(minRole("templates.manage"));
  if (authError) {
    return { error: "Unauthorized" };
  }
  if (hasInvalidId(id)) return { error: INVALID_ID_ERROR };

  if (!id) {
    return { error: "Template ID is required." };
  }

  try {
    await db.execute(`update public.templates set deleted_at = $1 where id = $2`, [new Date().toISOString(), id]);
  } catch (error) {
    console.error("Failed to delete template.", error instanceof Error ? error.message : error);
    return { error: "Failed to delete template." };
  }

  await logActivitySafe(principal.id, { action: "template.delete", entityType: "template", entityId: id, contactId: null });
  revalidatePath("/templates");
  return { success: true };
}

const SUPPORTED_META_BUTTONS = new Set(["QUICK_REPLY", "PHONE_NUMBER", "URL"]);

/** The header kind that needs a file with every message (IMAGE, VIDEO, DOCUMENT), or null. */
function mediaHeaderFormat(template: MetaMessageTemplate): TemplateMediaHeaderFormat | null {
  const format = template.components?.find((c) => c.type === "HEADER")?.format;
  return isTemplateMediaHeaderFormat(format) ? format : null;
}

/**
 * Why the CRM can't send this Meta template, or null if it can. The CRM fills
 * body variables and, for broadcasts, an image/video/document header (the file
 * is attached to the broadcast); anything needing other parameters is skipped.
 * Media headers need templates.header_format (migration 004).
 */
function unsupportedMetaTemplateReason(template: MetaMessageTemplate, canStoreMediaHeader: boolean): string | null {
  if (template.name === "hello_world") return "Meta's sample, only sendable from test numbers";
  if (template.category === "AUTHENTICATION") return "authentication template";
  if (template.parameter_format === "NAMED") return "uses named variables";

  const components = template.components ?? [];
  if (!components.some((c) => c.type === "BODY" && c.text)) return "no body text";

  for (const component of components) {
    if (component.type === "HEADER") {
      if (isTemplateMediaHeaderFormat(component.format)) {
        if (!canStoreMediaHeader) return "has an image/video/document header; apply database update 004 first";
      } else if (component.format && component.format !== "TEXT") {
        return `has a ${component.format.toLowerCase()} header`;
      }
      if (component.text?.includes("{{")) return "has a variable in the header";
    }
    if (component.type === "BUTTONS") {
      for (const button of component.buttons ?? []) {
        if (!SUPPORTED_META_BUTTONS.has(button.type)) return `has a ${button.type} button`;
        if (button.url?.includes("{{")) return "has a variable in a button link";
      }
    }
  }
  return null;
}

export interface SyncMetaTemplatesResult {
  error?: string;
  success?: boolean;
  imported?: number;
  approved?: number;
  skipped?: string[];
  /** Templates removed from the CRM because they no longer exist at Meta. */
  removed?: string[];
}

/**
 * Copies the message templates from Meta (WhatsApp Manager) into the CRM so
 * they can be used in broadcasts and sent outside the 24-hour window. Only
 * templates Meta has approved get an approval date; re-running the sync
 * refreshes text, category and approval status.
 */
export async function syncMetaTemplates(): Promise<SyncMetaTemplatesResult> {
  const { error: authError, principal } = await requireActionRole(minRole("templates.manage"));
  if (authError) {
    return { error: "Unauthorized" };
  }

  let metaTemplates: MetaMessageTemplate[];
  try {
    metaTemplates = await fetchWhatsAppMessageTemplates();
  } catch (err) {
    return {
      error: err instanceof Error ? err.message : "Could not load templates from Meta.",
    };
  }

  type ExistingTemplate = {
    id: string;
    name: string;
    meta_template_id: string | null;
    approved_at: string | null;
    deleted_at: string | null;
  };
  let allRows: ExistingTemplate[];
  try {
    allRows = await db.query<ExistingTemplate>(
      `select id, name, meta_template_id, approved_at, deleted_at from public.templates`,
    );
  } catch (error) {
    console.error("Could not load CRM templates.", error instanceof Error ? error.message : error);
    return { error: "Could not load CRM templates." };
  }
  const existingRows = allRows.filter((row) => !row.deleted_at);
  // templates.header_format comes with migration 004; until it is applied,
  // templates with a media header are skipped as before.
  let canStoreMediaHeader = false;
  try {
    canStoreMediaHeader = Boolean(
      await db.maybeOne(
        `select 1 from information_schema.columns
          where table_schema = 'public' and table_name = 'templates' and column_name = 'header_format'`,
      ),
    );
  } catch {
    canStoreMediaHeader = false;
  }
  // Templates deleted in the CRM stay hidden instead of coming back on every sync.
  const deletedMetaIds = new Set(
    allRows.filter((row) => row.deleted_at && row.meta_template_id).map((row) => row.meta_template_id),
  );

  const skipped: string[] = [];
  let imported = 0;
  let approved = 0;

  for (const template of metaTemplates) {
    if (deletedMetaIds.has(template.id)) continue;
    const reason = unsupportedMetaTemplateReason(template, canStoreMediaHeader);
    if (reason) {
      skipped.push(`${template.name} (${reason})`);
      continue;
    }

    const body = template.components?.find((c) => c.type === "BODY") as
      | { text?: string; example?: { body_text?: string[][] } }
      | undefined;
    const samples = body?.example?.body_text?.[0] ?? [];
    const variables: Record<string, string> = {};
    samples.forEach((sample, index) => {
      variables[String(index + 1)] = sample;
    });

    const isApproved = template.status === "APPROVED";
    if (isApproved) approved++;

    // Match on Meta's ID; fall back to a CRM-only template with the same name.
    const existing =
      existingRows?.find((row) => row.meta_template_id === template.id) ??
      existingRows?.find((row) => !row.meta_template_id && row.name === template.name);

    const row = {
      name: template.name,
      category: template.category,
      language: template.language,
      body_text: body?.text ?? "",
      variables,
      meta_template_id: template.id,
      approved_at: isApproved ? existing?.approved_at ?? new Date().toISOString() : null,
      header_format: mediaHeaderFormat(template),
    };
    // Only written once migration 004 is applied (a media-header template is skipped before that).
    const headerSet = canStoreMediaHeader ? ", header_format = $9" : "";
    const headerColumn = canStoreMediaHeader ? ", header_format" : "";
    const headerValue = canStoreMediaHeader ? ", $8" : "";
    const headerParams = canStoreMediaHeader ? [row.header_format] : [];

    try {
      if (existing) {
        await db.execute(
          `update public.templates
           set name = $1, category = $2, language = $3, body_text = $4, variables = $5::jsonb,
               meta_template_id = $6, approved_at = $7${headerSet}
           where id = $8`,
          [row.name, row.category, row.language, row.body_text, JSON.stringify(row.variables), row.meta_template_id, row.approved_at, existing.id, ...headerParams],
        );
      } else {
        await db.execute(
          `insert into public.templates (name, category, language, body_text, variables, meta_template_id, approved_at${headerColumn})
           values ($1, $2, $3, $4, $5::jsonb, $6, $7${headerValue})`,
          [row.name, row.category, row.language, row.body_text, JSON.stringify(row.variables), row.meta_template_id, row.approved_at, ...headerParams],
        );
      }
    } catch (error) {
      console.error(`Could not save template "${template.name}":`, error instanceof Error ? error.message : error);
      return { error: `Could not save the template "${template.name}".` };
    }
    imported++;
  }

  // Templates deleted in WhatsApp Manager no longer come back from Meta, so
  // hide the CRM copies too. The list above is Meta's complete list (every
  // page was read), including templates the CRM can't use, so only templates
  // that are really gone are removed. CRM-only templates are never touched.
  const metaIds = new Set(metaTemplates.map((template) => template.id));
  const gone = existingRows.filter((row) => row.meta_template_id && !metaIds.has(row.meta_template_id));
  const removed: string[] = [];
  if (gone.length > 0) {
    try {
      await db.execute(`update public.templates set deleted_at = $1 where id = any($2::uuid[])`, [
        new Date().toISOString(),
        gone.map((row) => row.id),
      ]);
    } catch (error) {
      console.error("Could not remove deleted templates:", error instanceof Error ? error.message : error);
      return { error: "Could not remove templates that were deleted at Meta." };
    }
    removed.push(...gone.map((row) => row.name));
  }

  await logActivitySafe(principal.id, { action: "template.sync", entityType: "template", entityId: null, contactId: null, details: { imported, approved, skipped, removed } });
  revalidatePath("/templates");
  revalidatePath("/broadcasts/new");
  return { success: true, imported, approved, skipped, removed };
}

export interface ChatTemplate {
  id: string;
  name: string;
  language: string;
  body_text: string;
  variables: Record<string, string>;
  /** "meta": approved WhatsApp template, sendable any time. "crm": plain text, 24-hour window only. */
  kind: "meta" | "crm";
}

/**
 * Templates that can be sent to one contact from their chat: Meta-approved
 * ones, plus the CRM's own templates (sent as plain text). Meta templates that
 * aren't approved yet are left out.
 */
export async function getChatTemplates(): Promise<ChatTemplate[]> {
  const { error: authError } = await requireActionAuth();
  if (authError) return [];

  type ChatTemplateRow = {
    id: string;
    name: string;
    language: string;
    body_text: string | null;
    variables: Record<string, string> | null;
    meta_template_id: string | null;
    approved_at: string | null;
    header_format: string | null;
  };
  let data: ChatTemplateRow[];
  try {
    data = await db.query<ChatTemplateRow>(
      `select id, name, language, body_text, variables, meta_template_id, approved_at,
              to_jsonb(t) ->> 'header_format' as header_format
       from public.templates t
       where deleted_at is null
       order by name asc`,
    );
  } catch {
    // The old query ignored errors and showed no templates.
    data = [];
  }

  return data
    // A template with an image/video/document header can only be sent as a broadcast (the file is attached there).
    .filter((row) => (!row.meta_template_id || row.approved_at) && !isTemplateMediaHeaderFormat(row.header_format))
    .map((row) => ({
      id: row.id,
      name: row.name,
      language: row.language,
      body_text: row.body_text ?? "",
      variables: row.variables ?? {},
      kind: row.meta_template_id ? "meta" : "crm",
    }));
}
