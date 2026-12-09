// scope: system: erasing runs for a super admin (checked by the caller) or the nightly job, on any contact.
import { dbSystem, type Queryable } from "@/lib/db";
import { logActivity } from "@/lib/activity";
import {
  isInboundMediaPath,
  mediaStoragePathFromUrl,
  PORTFOLIO_BUCKET,
  removeContactFolders,
  removeStoredFiles,
  WHATSAPP_MEDIA_BUCKET,
} from "@/lib/storage";

/**
 * Erasing a contact for good (VAPT package 11; vapt-11-plan.md): a person who
 * asks to be forgotten, or a deleted contact once its 30 days are up
 * (lib/retention.ts). Removes the contact and everything about them: chats
 * (also messages from their number that were never linked), notes, follow-ups,
 * portfolio updates, group links, read marks, access grants, broadcast
 * recipient rows (also unlinked ones with their number) and their id in
 * broadcast target lists, and their files in storage. Activity log entries
 * stay (who did what), but their details are emptied (migration 011).
 *
 * The id goes into erased_contacts (kept for good: a backup of any age could
 * be uploaded and restored), so a restore erases them again
 * (reEraseAfterRestore).
 */

export type ErasureCounts = {
  messages: number;
  notes: number;
  followUps: number;
  portfolioUpdates: number;
  broadcastRecipients: number;
  logEntriesCleared: number;
  /** Files removed from storage, or null when storage couldn't be reached (see filesError). */
  files: number | null;
  filesError?: string;
};

type Who = { actorId: string | null; reason: "request" | "retention" | "restore" };

/** Deletes every row about the contact; returns the counts and the files they pointed at. */
async function deleteRows(tx: Queryable, contactId: string, phoneHash: string | null) {
  // Messages from their number that were never linked to a contact go too. File paths come back
  // from the same delete, so a message arriving meanwhile can't leave its file behind.
  const messages = await tx.query<{ media_url: string | null }>(
    `delete from public.whatsapp_messages
      where contact_id = $1 or ($2::text is not null and contact_id is null and phone_hash = $2)
      returning media_url`,
    [contactId, phoneHash],
  );
  const portfolio = await tx.query<{ file_path: string }>(
    "delete from public.portfolio_updates where contact_id = $1 returning file_path",
    [contactId],
  );
  const notes = await tx.execute("delete from public.interactions where contact_id = $1", [contactId]);
  const followUps = await tx.execute("delete from public.follow_ups where contact_id = $1", [contactId]);
  const broadcastRecipients = await tx.execute(
    `delete from public.broadcast_recipients
      where contact_id = $1 or ($2::text is not null and contact_id is null and phone_hash = $2)`,
    [contactId, phoneHash],
  );
  await tx.execute(
    "update public.broadcasts set target_ids = array_remove(target_ids, $1::text) where $1::text = any(target_ids)",
    [contactId],
  );
  await tx.execute("delete from public.contact_groups where contact_id = $1", [contactId]);
  // contact_reads and user_access_grants go with the contact (on delete cascade).
  await tx.execute("delete from public.contacts where id = $1", [contactId]);
  return {
    counts: { messages: messages.length, notes, followUps, portfolioUpdates: portfolio.length, broadcastRecipients },
    mediaUrls: messages.map((row) => row.media_url),
    portfolioPaths: portfolio.map((row) => row.file_path),
  };
}

/**
 * Erases one contact. Returns null if there is no such contact. The database
 * part is one transaction with its log entry; files are removed after it
 * (a failure there is reported, the rows are already gone).
 */
export async function eraseContactData(contactId: string, who: Who): Promise<ErasureCounts | null> {
  const erased = await dbSystem.tx(async (tx) => {
    const contact = await tx.maybeOne<{ phone_hash: string | null }>(
      "select phone_hash from public.contacts where id = $1 for update",
      [contactId],
    );
    if (!contact) return null;
    const rows = await deleteRows(tx, contactId, contact.phone_hash);
    // After the contact row is gone: the function refuses a contact that still exists.
    const cleared = await tx.one<{ n: string }>("select public.forget_contact_in_activity_log($1) as n", [contactId]);
    await tx.execute(
      `insert into public.erased_contacts (contact_id) values ($1)
       on conflict (contact_id) do update set erased_at = now()`,
      [contactId],
    );
    const counts = { ...rows.counts, logEntriesCleared: Number(cleared.n) };
    // No name or phone in the entry: only the id and what was removed.
    await logActivity(
      who.actorId,
      { action: "contact.erased", entityType: "contact", entityId: contactId, contactId, details: { reason: who.reason, ...counts } },
      tx,
    );
    return { counts, mediaUrls: rows.mediaUrls, portfolioPaths: rows.portfolioPaths };
  });
  if (!erased) return null;

  let files: number | null = null;
  let filesError: string | undefined;
  try {
    // Received files belong to one message each. A file we sent may be a broadcast or template
    // header shared with other people, so only the contact's own upload folder goes (below).
    const received = erased.mediaUrls
      .map((url) => (url ? mediaStoragePathFromUrl(url) : null))
      .filter((path): path is string => path !== null && isInboundMediaPath(path));
    files =
      (await removeStoredFiles(WHATSAPP_MEDIA_BUCKET, received)) +
      (await removeStoredFiles(PORTFOLIO_BUCKET, erased.portfolioPaths)) +
      (await removeContactFolders(contactId));
  } catch (err) {
    filesError = err instanceof Error ? err.message : "Storage could not be reached.";
    console.error(`[erase] files of contact ${contactId} not removed:`, filesError);
  }
  return { ...erased.counts, files, ...(filesError ? { filesError } : {}) };
}

/**
 * Contacts erased earlier that are back (a restore from an older backup):
 * erased again. Runs after every restore and in the nightly job, so one that
 * failed after a restore is caught the next night. Each contact on its own.
 */
export async function reEraseAfterRestore(actorId: string | null): Promise<{ erased: number; failed: number }> {
  const back = await dbSystem.query<{ contact_id: string }>(
    `select e.contact_id from public.erased_contacts e
      where exists (select 1 from public.contacts c where c.id = e.contact_id)`,
  );
  let erased = 0;
  let failed = 0;
  for (const { contact_id } of back) {
    try {
      if (await eraseContactData(contact_id, { actorId, reason: "restore" })) erased += 1;
    } catch (err) {
      failed += 1;
      console.error(`[erase] contact ${contact_id} could not be erased again:`, err instanceof Error ? err.message : err);
    }
  }
  return { erased, failed };
}
