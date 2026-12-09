// scope: system: erasing runs for a super admin (checked by the caller), the nightly job or a restore, on any contact.
import { dbSystem, type Queryable } from "@/lib/db";
import { logActivity } from "@/lib/activity";
import { phoneHash, phoneMatch } from "@/lib/pii";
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
 * The id and phone hash go into erased_contacts (kept for good: a backup of
 * any age could be uploaded and restored), so a restore erases them again in
 * its own transaction (reEraseInRestore). Files that storage refused go into
 * erasure_pending_files and the nightly job retries them (retryPendingFiles).
 */

export type ErasureCounts = {
  messages: number;
  notes: number;
  followUps: number;
  portfolioUpdates: number;
  broadcastRecipients: number;
  logEntriesCleared: number;
  /** Files removed from storage. */
  files: number;
  /** Files storage couldn't remove now: queued for the nightly job. */
  filesPending: number;
};

/** What an erasure leaves to remove from storage once its rows are gone. */
export type FilesToRemove = { received: string[]; portfolio: string[]; contactIds: string[] };

/** erasure_pending_files.bucket for "this contact's upload folders" (path = the contact id). */
const CONTACT_FOLDERS = "contact-folders";

type Who = { actorId: string | null; reason: "request" | "retention" | "restore" };

/** Unlinked rows (contact_id null) from this number: by hash, or by the plain number for rows saved before hashes. */
function unlinkedFrom(phone: string | null, params: unknown[]): string {
  return phone && phone.replace(/\D/g, "") ? ` or (contact_id is null and ${phoneMatch("", params, phone)})` : "";
}

/** Deletes every row about the contact; returns the counts and the files they pointed at. */
async function deleteRows(tx: Queryable, contactId: string, phone: string | null) {
  // File paths come back from the same delete, so a message arriving meanwhile can't leave its file behind.
  const messageParams: unknown[] = [contactId];
  const messages = await tx.query<{ media_url: string | null }>(
    `delete from public.whatsapp_messages where contact_id = $1${unlinkedFrom(phone, messageParams)} returning media_url`,
    messageParams,
  );
  const portfolio = await tx.query<{ file_path: string }>(
    "delete from public.portfolio_updates where contact_id = $1 returning file_path",
    [contactId],
  );
  const notes = await tx.execute("delete from public.interactions where contact_id = $1", [contactId]);
  const followUps = await tx.execute("delete from public.follow_ups where contact_id = $1", [contactId]);
  const recipientParams: unknown[] = [contactId];
  const broadcastRecipients = await tx.execute(
    `delete from public.broadcast_recipients where contact_id = $1${unlinkedFrom(phone, recipientParams)}`,
    recipientParams,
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
    received: receivedFiles(messages),
    portfolio: portfolio.map((row) => row.file_path),
  };
}

/** Received files belong to one message each. A file we sent may be a broadcast or template
 * header shared with other people, so only the contact's own upload folder goes (removeContactFolders). */
function receivedFiles(rows: Array<{ media_url: string | null }>): string[] {
  return rows
    .map((row) => (row.media_url ? mediaStoragePathFromUrl(row.media_url) : null))
    .filter((path): path is string => path !== null && isInboundMediaPath(path));
}

/**
 * The database part of an erasure, in the caller's transaction, with its log
 * entry. Null if there is no such contact (or, with deletedBefore, if it is
 * not deleted since before then: the nightly job re-checks what it picked).
 */
async function eraseContactRows(
  tx: Queryable,
  contactId: string,
  who: Who,
  options: { deletedBefore?: string } = {},
): Promise<{ counts: Omit<ErasureCounts, "files" | "filesPending">; files: FilesToRemove } | null> {
  const contact = await tx.maybeOne<{ phone: string | null; phone_hash: string | null }>(
    `select phone, phone_hash from public.contacts
      where id = $1 and ($2::timestamptz is null or (deleted_at is not null and deleted_at < $2::timestamptz))
      for update`,
    [contactId, options.deletedBefore ?? null],
  );
  if (!contact) return null;
  const rows = await deleteRows(tx, contactId, contact.phone);
  // Recorded before the log is emptied: the function refuses an id that isn't here. An id erased
  // before (a restore brought it back) keeps its first row.
  await tx.execute(
    "insert into public.erased_contacts (contact_id, phone_hash) values ($1, $2) on conflict (contact_id) do nothing",
    [contactId, contact.phone_hash ?? phoneHash(contact.phone)],
  );
  const cleared = await tx.one<{ n: string }>("select public.forget_contact_in_activity_log($1) as n", [contactId]);
  const counts = { ...rows.counts, logEntriesCleared: Number(cleared.n) };
  // No name or phone in the entry: only the id and what was removed.
  await logActivity(
    who.actorId,
    { action: "contact.erased", entityType: "contact", entityId: contactId, contactId, details: { reason: who.reason, ...counts } },
    tx,
  );
  return { counts, files: { received: rows.received, portfolio: rows.portfolio, contactIds: [contactId] } };
}

type PendingFile = { bucket: string; path: string };

async function removePending({ bucket, path }: PendingFile): Promise<number> {
  if (bucket === CONTACT_FOLDERS) return removeContactFolders(path);
  if (bucket === WHATSAPP_MEDIA_BUCKET || bucket === PORTFOLIO_BUCKET) return removeStoredFiles(bucket, [path]);
  throw new Error(`unknown bucket ${bucket}`);
}

/**
 * Removes an erasure's files, each on its own. Those storage refused go into
 * erasure_pending_files for the nightly job (their rows are gone, so nothing
 * else would find them again).
 */
export async function removeErasedFiles(files: FilesToRemove): Promise<{ removed: number; pending: number }> {
  const all: PendingFile[] = [
    ...files.received.map((path) => ({ bucket: WHATSAPP_MEDIA_BUCKET, path })),
    ...files.portfolio.map((path) => ({ bucket: PORTFOLIO_BUCKET, path })),
    ...files.contactIds.map((path) => ({ bucket: CONTACT_FOLDERS, path })),
  ];
  const results = await Promise.allSettled(all.map(removePending));
  let removed = 0;
  const failed: PendingFile[] = [];
  results.forEach((result, index) => {
    if (result.status === "fulfilled") removed += result.value;
    else failed.push(all[index]);
  });
  if (failed.length) {
    const reason = results.find((result) => result.status === "rejected") as PromiseRejectedResult;
    console.error(
      `[erase] ${failed.length} file(s) not removed, queued for the nightly job:`,
      reason.reason instanceof Error ? reason.reason.message : reason.reason,
    );
    try {
      await dbSystem.execute(
        `insert into public.erasure_pending_files (bucket, path)
         select * from unnest($1::text[], $2::text[]) on conflict do nothing`,
        [failed.map((file) => file.bucket), failed.map((file) => file.path)],
      );
    } catch (err) {
      // Last resort: the paths (no personal data) in the server log, to remove by hand.
      console.error("[erase] could not queue the files:", err instanceof Error ? err.message : err, JSON.stringify(failed));
    }
  }
  return { removed, pending: failed.length };
}

/** The nightly job: tries the queued files again; a removed (or already gone) one leaves the queue. */
export async function retryPendingFiles(): Promise<{ removed: number; left: number }> {
  const queued = await dbSystem.query<PendingFile>(
    "select bucket, path from public.erasure_pending_files order by added_at limit 1000",
  );
  let removed = 0;
  let left = 0;
  for (const file of queued) {
    try {
      removed += await removePending(file);
      await dbSystem.execute("delete from public.erasure_pending_files where bucket = $1 and path = $2", [file.bucket, file.path]);
    } catch {
      left += 1;
    }
  }
  return { removed, left };
}

/**
 * Erases one contact. Returns null if there is no such contact. The database
 * part is one transaction with its log entry; files are removed after it.
 */
export async function eraseContactData(
  contactId: string,
  who: Who,
  options: { deletedBefore?: string } = {},
): Promise<ErasureCounts | null> {
  const erased = await dbSystem.tx((tx) => eraseContactRows(tx, contactId, who, options));
  if (!erased) return null;
  const { removed, pending } = await removeErasedFiles(erased.files);
  return { ...erased.counts, files: removed, filesPending: pending };
}

/**
 * Inside a restore's transaction (lib/restore.ts), after the backup's rows are
 * in: erases again every erased contact the backup brought back, and unlinked
 * messages and recipient rows from an erased person's number that the backup
 * holds (from before their erasure). If this fails the restore is undone.
 * Removing the files is left to the caller, after the commit.
 */
export async function reEraseInRestore(
  tx: Queryable,
  actorId: string | null,
): Promise<{ erased: number; unlinked: number; files: FilesToRemove }> {
  const files: FilesToRemove = { received: [], portfolio: [], contactIds: [] };
  const back = await tx.query<{ contact_id: string }>(
    "select e.contact_id from public.erased_contacts e join public.contacts c on c.id = e.contact_id",
  );
  let erased = 0;
  for (const { contact_id } of back) {
    const result = await eraseContactRows(tx, contact_id, { actorId, reason: "restore" });
    if (!result) continue;
    erased += 1;
    files.received.push(...result.files.received);
    files.portfolio.push(...result.files.portfolio);
    files.contactIds.push(...result.files.contactIds);
  }
  // Rows saved before phone hashes (a backup from before 25 Nov 2026) have none and can't be matched here.
  const messages = await tx.query<{ media_url: string | null }>(
    `delete from public.whatsapp_messages m using public.erased_contacts e
      where m.contact_id is null and e.phone_hash is not null and m.phone_hash = e.phone_hash and m.created_at <= e.erased_at
      returning m.media_url`,
  );
  files.received.push(...receivedFiles(messages));
  const recipients = await tx.execute(
    `delete from public.broadcast_recipients r using public.erased_contacts e
      where r.contact_id is null and e.phone_hash is not null and r.phone_hash = e.phone_hash and r.created_at <= e.erased_at`,
  );
  return { erased, unlinked: messages.length + recipients, files };
}

/**
 * Safety net for the nightly job: erased contacts that exist again (a restore
 * does this itself, so normally none). Each contact on its own.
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
