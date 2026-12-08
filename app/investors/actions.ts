"use server";

import { revalidatePath } from "next/cache";
import { logActivity } from "@/lib/activity";
import { canModifyOwn, NOT_YOURS_ERROR, withCanModify, type Attribution } from "@/lib/attribution";
import { FOLLOW_UP_COLUMNS } from "@/lib/detail-columns";
import { canSeeContact, CONTACT_NOT_FOUND } from "@/lib/access";
import { requireActionAuth, type Principal } from "@/lib/auth";
import { dbAs } from "@/lib/db";
import { encryptField } from "@/lib/encryption";
import { generateFollowUpSuggestion } from "@/lib/contact-ai";
import { loadAiAbout } from "@/lib/ai-context";
import { todayAsISODate } from "@/lib/format";
import { isValidDate, hasInvalidId, INVALID_ID_ERROR } from "@/lib/validate";
import { takeLimit } from "@/lib/rate-limit";

export type FollowUp = Attribution & {
  id: string;
  due_date: string;
  message: string;
  is_done: boolean;
  created_at: string;
  completed_by_name?: string | null;
};


/** Pages that show a contact's follow-ups. */
function revalidateFollowUpPages(contactId: string) {
  revalidatePath("/investors");
  revalidatePath(`/investors/${contactId}`);
  revalidatePath(`/contacts/${contactId}`);
}

/** The contact row the follow-up actions check for (null when it doesn't exist or the lookup failed). */
async function findContact(principal: Principal, contactId: string) {
  try {
    return await dbAs(principal).maybeOne<{ id: string; tags: string[] | null }>(
      `select id, tags from public.contacts where id = $1`,
      [contactId],
    );
  } catch {
    return null;
  }
}

type FollowUpCheck = {
  id: string;
  contact_id: string | null;
  message: string | null;
  is_done: boolean | null;
  created_by: string | null;
};

async function findFollowUp(principal: Principal, followUpId: string) {
  try {
    return await dbAs(principal).maybeOne<FollowUpCheck>(
      `select id, contact_id, message, is_done, created_by from public.follow_ups where id = $1`,
      [followUpId],
    );
  } catch {
    return null;
  }
}

export async function getFollowUps(contactId: string) {
  const { error: authError, principal } = await requireActionAuth();
  if (authError) return { error: "Unauthorized" };
  if (hasInvalidId(contactId)) return { error: INVALID_ID_ERROR };
  // A contact this person can't see is "not found" (lib/access.ts).
  if (!(await canSeeContact(principal, contactId).catch(() => false))) return { error: CONTACT_NOT_FOUND };

  const normalizedContactId = contactId.trim();
  if (!normalizedContactId) return { error: "The contact could not be found." };

  let followUps: FollowUp[];
  try {
    followUps = await dbAs(principal).query<FollowUp>(
      `select ${FOLLOW_UP_COLUMNS}
       from public.follow_ups f
       where f.contact_id = $1 and f.deleted_at is null
       order by f.is_done asc, f.due_date asc, f.created_at asc`,
      [normalizedContactId],
    );
  } catch {
    return { error: "Follow-ups could not be loaded." };
  }

  return { followUps: withCanModify(followUps, principal) };
}

export type SuggestFollowUpResult =
  | { success: true; needed: true; dueDate: string; message: string }
  | { success: true; needed: false }
  | { error: string };

/**
 * Uses AI (Claude) to suggest a follow-up for an investor based on their
 * WhatsApp history and meeting notes. This only returns a suggestion for
 * the user to review — it does not save anything. The user still confirms
 * and saves it through the existing addFollowUp flow (the manual Add
 * Follow-up dialog, pre-filled with this suggestion).
 */
export async function suggestFollowUp(
  contactId: string,
): Promise<SuggestFollowUpResult> {
  const { error: authError, principal } = await requireActionAuth();
  if (authError) return { error: "Unauthorized" };
  if (hasInvalidId(contactId)) return { error: INVALID_ID_ERROR };
  // A contact this person can't see is "not found" (lib/access.ts).
  if (!(await canSeeContact(principal, contactId).catch(() => false))) return { error: CONTACT_NOT_FOUND };
  const limited = await takeLimit("ai", principal.id);
  if (limited) return { error: limited.message };

  const normalizedContactId = contactId.trim();
  if (!normalizedContactId) return { error: "The contact could not be found." };

  const contact = await findContact(principal, normalizedContactId);
  if (!contact) return { error: "The contact could not be found." };

  type MessageRow = { direction: string; message_text: string | null; sent_at: string; created_at: string };
  type NoteRow = { note: string; created_at: string };
  let messages: MessageRow[];
  let notes: NoteRow[];
  try {
    [messages, notes] = await Promise.all([
      dbAs(principal).query<MessageRow>(
        `select direction, message_text, sent_at, created_at
         from public.whatsapp_messages
         where contact_id = $1 and deleted_at is null
         order by sent_at asc`,
        [normalizedContactId],
      ),
      dbAs(principal).query<NoteRow>(
        `select note, created_at
         from public.interactions
         where contact_id = $1 and type = 'meeting' and deleted_at is null
         order by created_at asc`,
        [normalizedContactId],
      ),
    ]);
  } catch {
    return { error: "Could not load WhatsApp history or meeting notes." };
  }

  try {
    const suggestion = await generateFollowUpSuggestion(
      messages,
      notes,
      todayAsISODate(),
      await loadAiAbout(normalizedContactId),
    );

    if (!suggestion.needed) {
      return { success: true, needed: false };
    }

    return {
      success: true,
      needed: true,
      dueDate: suggestion.dueDate,
      message: suggestion.message,
    };
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : "Failed to generate a follow-up suggestion.";
    return { error: msg };
  }
}

export async function addFollowUp(
  contactId: string,
  dueDate: string,
  message: string,
) {
  const { error: authError, principal } = await requireActionAuth();
  if (authError) return { error: "Unauthorized" };
  if (hasInvalidId(contactId)) return { error: INVALID_ID_ERROR };
  // A contact this person can't see is "not found" (lib/access.ts).
  if (!(await canSeeContact(principal, contactId).catch(() => false))) return { error: CONTACT_NOT_FOUND };

  const normalizedContactId = contactId.trim();
  const normalizedDueDate = dueDate.trim();
  const normalizedMessage = message.trim();

  if (!normalizedContactId) return { error: "The contact could not be found." };
  if (!isValidDate(normalizedDueDate)) return { error: "Select a valid follow-up date." };
  if (normalizedDueDate < todayAsISODate()) {
    return { error: "Follow-up date cannot be before today." };
  }
  if (!normalizedMessage) return { error: "Follow-up message is required." };

  const contact = await findContact(principal, normalizedContactId);
  if (!contact) return { error: "The contact could not be found." };

  try {
    await dbAs(principal).tx(async (tx) => {
      const { id } = await tx.one<{ id: string }>(
        `insert into public.follow_ups (contact_id, due_date, message, is_done, created_by)
         values ($1, $2, $3, false, $4) returning id`,
        [normalizedContactId, normalizedDueDate, encryptField(normalizedMessage), principal.id],
      );
      await logActivity(
        principal.id,
        { action: "follow_up.create", entityType: "follow_up", entityId: id, contactId: normalizedContactId, details: { dueDate: normalizedDueDate } },
        tx,
      );
    });
  } catch {
    return { error: "The follow-up could not be saved." };
  }

  revalidateFollowUpPages(normalizedContactId);
  return { success: true };
}

export async function markFollowUpAsDone(followUpId: string, contactId: string) {
  const { error: authError, principal } = await requireActionAuth();
  if (authError) return { error: "Unauthorized" };
  if (hasInvalidId(followUpId, contactId)) return { error: INVALID_ID_ERROR };
  // A contact this person can't see is "not found" (lib/access.ts).
  if (!(await canSeeContact(principal, contactId).catch(() => false))) return { error: CONTACT_NOT_FOUND };

  const normalizedFollowUpId = followUpId.trim();
  const normalizedContactId = contactId.trim();

  if (!normalizedFollowUpId) return { error: "Invalid follow-up ID." };
  if (!normalizedContactId) return { error: "The contact could not be found." };

  const contact = await findContact(principal, normalizedContactId);
  if (!contact) return { error: "The contact could not be found." };

  // 2. Verify follow-up exists, belongs to contact, and is not already done
  const followUp = await findFollowUp(principal, normalizedFollowUpId);
  if (!followUp) return { error: "Follow-up not found." };

  if (followUp.contact_id !== normalizedContactId) {
    return { error: "Follow-up does not belong to this investor." };
  }

  if (followUp.is_done) {
    return { error: "This follow-up has already been completed." };
  }

  // 3. Insert interaction record representing the completed follow-up
  // The interaction and the "done" flag are saved together, so an orphaned interaction is never left behind.
  let recorded = false;
  try {
    recorded = await dbAs(principal).tx(async (tx) => {
      await tx.execute(
        `insert into public.interactions (contact_id, type, note, created_by) values ($1, 'follow_up', $2, $3)`,
        [normalizedContactId, encryptField(followUp.message), principal.id],
      );
      // Conditional on is_done = false to avoid a race with another completion.
      const updated = await tx.execute(
        `update public.follow_ups set is_done = true, completed_by = $2 where id = $1 and is_done = false`,
        [normalizedFollowUpId, principal.id],
      );
      if (updated === 0) throw new Error("Follow-up was already completed.");
      await logActivity(
        principal.id,
        { action: "follow_up.complete", entityType: "follow_up", entityId: normalizedFollowUpId, contactId: normalizedContactId },
        tx,
      );
      return true;
    });
  } catch {
    recorded = false;
  }
  if (!recorded) return { error: "Failed to mark follow-up as done." };

  revalidateFollowUpPages(normalizedContactId);
  return { success: true };
}

export async function editFollowUp(
  followUpId: string,
  contactId: string,
  dueDate: string,
  message: string,
) {
  const { error: authError, principal } = await requireActionAuth();
  if (authError) return { error: "Unauthorized" };
  if (hasInvalidId(followUpId, contactId)) return { error: INVALID_ID_ERROR };
  // A contact this person can't see is "not found" (lib/access.ts).
  if (!(await canSeeContact(principal, contactId).catch(() => false))) return { error: CONTACT_NOT_FOUND };

  const normalizedFollowUpId = followUpId.trim();
  const normalizedContactId = contactId.trim();
  const normalizedDueDate = dueDate.trim();
  const normalizedMessage = message.trim();

  if (!normalizedFollowUpId) return { error: "Invalid follow-up ID." };
  if (!normalizedContactId) return { error: "The contact could not be found." };
  if (!isValidDate(normalizedDueDate)) return { error: "Select a valid follow-up date." };
  if (normalizedDueDate < todayAsISODate()) {
    return { error: "Follow-up date cannot be before today." };
  }
  if (!normalizedMessage) return { error: "Follow-up message is required." };

  const contact = await findContact(principal, normalizedContactId);
  if (!contact) return { error: "The contact could not be found." };

  // Verify follow-up exists, belongs to contact, and is pending (is_done === false)
  const followUp = await findFollowUp(principal, normalizedFollowUpId);
  if (!followUp) return { error: "Follow-up not found." };
  if (followUp.contact_id !== normalizedContactId) {
    return { error: "Follow-up does not belong to this investor." };
  }
  // Users may edit only follow-ups they added; admins and super admins any.
  if (!canModifyOwn(principal, followUp.created_by)) return { error: NOT_YOURS_ERROR };
  if (followUp.is_done) {
    return { error: "Completed follow-ups cannot be edited." };
  }

  try {
    await dbAs(principal).tx(async (tx) => {
      await tx.execute(
        `update public.follow_ups set due_date = $1, message = $2 where id = $3 and is_done = false`,
        [normalizedDueDate, encryptField(normalizedMessage), normalizedFollowUpId],
      );
      await logActivity(
        principal.id,
        { action: "follow_up.update", entityType: "follow_up", entityId: normalizedFollowUpId, contactId: normalizedContactId, details: { dueDate: normalizedDueDate } },
        tx,
      );
    });
  } catch {
    return { error: "The follow-up could not be updated." };
  }

  revalidateFollowUpPages(normalizedContactId);
  return { success: true };
}

export async function deleteFollowUp(followUpId: string, contactId: string) {
  const { error: authError, principal } = await requireActionAuth();
  if (authError) return { error: "Unauthorized" };
  if (hasInvalidId(followUpId, contactId)) return { error: INVALID_ID_ERROR };
  // A contact this person can't see is "not found" (lib/access.ts).
  if (!(await canSeeContact(principal, contactId).catch(() => false))) return { error: CONTACT_NOT_FOUND };

  const normalizedFollowUpId = followUpId.trim();
  const normalizedContactId = contactId.trim();

  if (!normalizedFollowUpId) return { error: "Invalid follow-up ID." };
  if (!normalizedContactId) return { error: "The contact could not be found." };

  const contact = await findContact(principal, normalizedContactId);
  if (!contact) return { error: "The contact could not be found." };

  // Verify follow-up exists, belongs to contact, and is pending (is_done === false)
  const followUp = await findFollowUp(principal, normalizedFollowUpId);
  if (!followUp) return { error: "Follow-up not found." };
  if (followUp.contact_id !== normalizedContactId) {
    return { error: "Follow-up does not belong to this investor." };
  }
  // Users may delete only follow-ups they added; admins and super admins any.
  if (!canModifyOwn(principal, followUp.created_by)) return { error: NOT_YOURS_ERROR };
  if (followUp.is_done) {
    return { error: "This follow-up is completed and must be deleted using the completed follow-up deletion flow." };
  }

  try {
    await dbAs(principal).tx(async (tx) => {
      await tx.execute(
        `update public.follow_ups set deleted_at = $1 where id = $2 and is_done = false`,
        [new Date().toISOString(), normalizedFollowUpId],
      );
      await logActivity(
        principal.id,
        { action: "follow_up.delete", entityType: "follow_up", entityId: normalizedFollowUpId, contactId: normalizedContactId },
        tx,
      );
    });
  } catch {
    return { error: "The follow-up could not be deleted." };
  }

  revalidateFollowUpPages(normalizedContactId);
  return { success: true };
}

export async function deleteCompletedFollowUp(followUpId: string, contactId: string) {
  const { error: authError, principal } = await requireActionAuth();
  if (authError) return { error: "Unauthorized" };
  if (hasInvalidId(followUpId, contactId)) return { error: INVALID_ID_ERROR };
  // A contact this person can't see is "not found" (lib/access.ts).
  if (!(await canSeeContact(principal, contactId).catch(() => false))) return { error: CONTACT_NOT_FOUND };

  const normalizedFollowUpId = followUpId.trim();
  const normalizedContactId = contactId.trim();

  if (!normalizedFollowUpId) return { error: "Invalid follow-up ID." };
  if (!normalizedContactId) return { error: "The contact could not be found." };

  const contact = await findContact(principal, normalizedContactId);
  if (!contact) return { error: "The contact could not be found." };

  // Verify follow-up exists, belongs to contact, and is completed (is_done === true)
  const followUp = await findFollowUp(principal, normalizedFollowUpId);
  if (!followUp) return { error: "Follow-up not found." };
  if (followUp.contact_id !== normalizedContactId) {
    return { error: "Follow-up does not belong to this investor." };
  }
  // Users may delete only follow-ups they added; admins and super admins any.
  if (!canModifyOwn(principal, followUp.created_by)) return { error: NOT_YOURS_ERROR };
  if (!followUp.is_done) {
    return { error: "This follow-up is not completed." };
  }

  // Delete only the completed follow-up row. Historical interaction is preserved
  // because the schema does not link follow_up_id to interaction_id, preventing accidental
  // deletion of other follow_up interactions with identical messages.
  try {
    await dbAs(principal).tx(async (tx) => {
      await tx.execute(
        `update public.follow_ups set deleted_at = $1 where id = $2 and is_done = true`,
        [new Date().toISOString(), normalizedFollowUpId],
      );
      await logActivity(
        principal.id,
        { action: "follow_up.delete", entityType: "follow_up", entityId: normalizedFollowUpId, contactId: normalizedContactId },
        tx,
      );
    });
  } catch {
    return { error: "The completed follow-up could not be deleted." };
  }

  revalidateFollowUpPages(normalizedContactId);
  return { success: true };
}

