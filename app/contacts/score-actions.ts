"use server";

import { revalidatePath } from "next/cache";
import { logActivitySafe } from "@/lib/activity";
import { canSeeContact, CONTACT_NOT_FOUND } from "@/lib/access";
import { requireActionAuth } from "@/lib/auth";
import { dbAs } from "@/lib/db";
import { decryptJson, encryptField } from "@/lib/encryption";
import type { PortfolioAnalysis } from "@/lib/portfolio-types";
import { scoreProspect, type ScoringInput } from "@/lib/prospect-scoring";
import { loadContactHistory, type ContactHistory } from "@/lib/ai-context";
import { todayAsISODate } from "@/lib/format";
import {
  MAX_SCORE_REASON_CHARS,
  PROSPECT_SCORE_COLUMNS,
  type ProspectScore,
} from "@/lib/prospect-score-types";
import { hasInvalidId, INVALID_ID_ERROR } from "@/lib/validate";
import { takeLimit } from "@/lib/rate-limit";

function revalidateContact(contactId: string) {
  revalidatePath("/contacts");
  revalidatePath("/investors");
  revalidatePath(`/contacts/${contactId}`);
  revalidatePath(`/investors/${contactId}`);
}

/** Asks the AI for a score and reason from everything the CRM knows about the contact, and saves it as the AI suggestion. */
export async function suggestProspectScore(
  contactId: string,
): Promise<{ score: ProspectScore } | { error: string }> {
  const { error: authError, principal } = await requireActionAuth();
  if (authError) return { error: "Unauthorized" };
  if (hasInvalidId(contactId)) return { error: INVALID_ID_ERROR };
  // A contact this person can't see is "not found" (lib/access.ts).
  if (!(await canSeeContact(principal, contactId).catch(() => false))) return { error: CONTACT_NOT_FOUND };
  const limited = await takeLimit("ai", principal.id);
  if (limited) return { error: limited.message };

  const id = contactId.trim();
  let contact: ScoringInput["contact"] | null;
  try {
    contact = await dbAs(principal).maybeOne<ScoringInput["contact"]>(
      `select id, name, company, tags, notes, date_saved from public.contacts where id = $1 and deleted_at is null`,
      [id],
    );
  } catch {
    contact = null;
  }
  if (!contact) return { error: "The contact could not be found." };

  let history: ContactHistory;
  try {
    history = await loadContactHistory(id);
  } catch {
    return { error: "Could not load the contact's messages, notes or follow-ups." };
  }

  // The table may not exist yet; the score works without portfolio data.
  let portfolio: PortfolioAnalysis | null = null;
  try {
    const row = await dbAs(principal).maybeOne<{ analysis: PortfolioAnalysis | null }>(
      `select analysis from public.portfolio_updates
        where contact_id = $1 and analysis_status = 'done' and deleted_at is null
        order by created_at desc limit 1`,
      [id],
    );
    portfolio = decryptJson<PortfolioAnalysis>(row?.analysis ?? null);
  } catch {
    portfolio = null;
  }

  let result: { score: number; reason: string };
  try {
    result = await scoreProspect({ todayIsoDate: todayAsISODate(), contact, ...history, portfolio });
  } catch (err: unknown) {
    return { error: err instanceof Error ? err.message : "The score could not be generated." };
  }

  let saved: ProspectScore;
  try {
    saved = await dbAs(principal).one<ProspectScore>(
      `update public.contacts
          set ai_score = $2, ai_score_reason = $3, ai_scored_at = $4
        where id = $1
        returning ${PROSPECT_SCORE_COLUMNS}`,
      [id, result.score, encryptField(result.reason), new Date().toISOString()],
    );
  } catch {
    return { error: "The score could not be saved." };
  }

  revalidateContact(id);
  return { score: saved };
}

/** Saves the owner's own score and reason, which takes precedence over the AI suggestion. */
export async function setManualScore(
  contactId: string,
  score: number,
  reason: string,
): Promise<{ score: ProspectScore } | { error: string }> {
  const { error: authError, principal } = await requireActionAuth();
  if (authError) return { error: "Unauthorized" };
  if (hasInvalidId(contactId)) return { error: INVALID_ID_ERROR };
  // A contact this person can't see is "not found" (lib/access.ts).
  if (!(await canSeeContact(principal, contactId).catch(() => false))) return { error: CONTACT_NOT_FOUND };

  if (!Number.isInteger(score) || score < 1 || score > 5) return { error: "Choose a score from 1 to 5." };
  const cleanReason = reason.trim();
  if (cleanReason.length > MAX_SCORE_REASON_CHARS) {
    return { error: `Please keep the reason under ${MAX_SCORE_REASON_CHARS} characters.` };
  }

  const id = contactId.trim();
  let saved: ProspectScore;
  try {
    saved = await dbAs(principal).one<ProspectScore>(
      `update public.contacts
          set manual_score = $2, manual_score_reason = $3, manual_scored_at = $4
        where id = $1 and deleted_at is null
        returning ${PROSPECT_SCORE_COLUMNS}`,
      [id, score, encryptField(cleanReason || null), new Date().toISOString()],
    );
  } catch {
    return { error: "The score could not be saved." };
  }

  await logActivitySafe(principal.id, { action: "contact.score_set", entityType: "contact", entityId: id, contactId: id, details: { score } });
  revalidateContact(id);
  return { score: saved };
}

/** Removes the owner's override so the AI suggestion applies again. */
export async function clearManualScore(
  contactId: string,
): Promise<{ score: ProspectScore } | { error: string }> {
  const { error: authError, principal } = await requireActionAuth();
  if (authError) return { error: "Unauthorized" };
  if (hasInvalidId(contactId)) return { error: INVALID_ID_ERROR };
  // A contact this person can't see is "not found" (lib/access.ts).
  if (!(await canSeeContact(principal, contactId).catch(() => false))) return { error: CONTACT_NOT_FOUND };

  const id = contactId.trim();
  let saved: ProspectScore;
  try {
    saved = await dbAs(principal).one<ProspectScore>(
      `update public.contacts
          set manual_score = null, manual_score_reason = null, manual_scored_at = null
        where id = $1 and deleted_at is null
        returning ${PROSPECT_SCORE_COLUMNS}`,
      [id],
    );
  } catch {
    return { error: "The override could not be removed." };
  }

  await logActivitySafe(principal.id, { action: "contact.score_set", entityType: "contact", entityId: id, contactId: id, details: { score: null } });
  revalidateContact(id);
  return { score: saved };
}
