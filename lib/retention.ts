// scope: system: the nightly retention job runs for no person and works on every contact.
import { dbSystem } from "@/lib/db";
import { logActivitySafe } from "@/lib/activity";
import { eraseContactData, reEraseAfterRestore, retryPendingFiles } from "@/lib/contact-erasure";
import { isInboundMediaPath, mediaStoragePathFromUrl, PORTFOLIO_BUCKET, removeStoredFiles, WHATSAPP_MEDIA_BUCKET } from "@/lib/storage";

/**
 * The nightly retention job (VAPT package 11; vapt-11-plan.md), called by the
 * server's cron job through /api/retention/trigger after the nightly backup.
 *
 * - Deleted contacts: erased for good 30 days after they were deleted
 *   (lib/contact-erasure.ts).
 * - Deleted messages, notes, follow-ups, portfolio updates, broadcasts,
 *   templates and groups: removed 30 days after they were deleted (with a
 *   received WhatsApp file or a portfolio file).
 * - Erased contacts that exist again are erased again (reEraseAfterRestore;
 *   a restore does this itself, so this is only a safety net).
 * - Files an erasure couldn't remove from storage are tried again
 *   (retryPendingFiles).
 * - Activity log: purge_activity_log() (migration 011) removes entries past
 *   their fixed periods: "contact opened" 6 months, security events 2 years,
 *   the rest 1 year.
 *
 * 30 days matches the backups (lib/backup.ts), so after that nothing deleted
 * can come back from any copy. Live data has no age limit.
 */

export const DELETED_KEEP_DAYS = 30;

export type RetentionResult = {
  contactsErased: number;
  messages: number;
  notes: number;
  followUps: number;
  portfolioUpdates: number;
  broadcasts: number;
  templates: number;
  groups: number;
  contactsReErased: number;
  /** Files left by earlier erasures (storage was unreachable): removed now / still left. */
  pendingFilesRemoved: number;
  pendingFilesLeft: number;
  logContactViews: number;
  logOther: number;
  logSecurity: number;
  files: number;
  /** Steps that failed (the rest still ran). */
  problems: string[];
};

export async function runRetention(now = new Date()): Promise<RetentionResult> {
  const cutoff = new Date(now.getTime() - DELETED_KEEP_DAYS * 24 * 60 * 60 * 1000).toISOString();
  const result: RetentionResult = {
    contactsErased: 0,
    messages: 0,
    notes: 0,
    followUps: 0,
    portfolioUpdates: 0,
    broadcasts: 0,
    templates: 0,
    groups: 0,
    contactsReErased: 0,
    pendingFilesRemoved: 0,
    pendingFilesLeft: 0,
    logContactViews: 0,
    logOther: 0,
    logSecurity: 0,
    files: 0,
    problems: [],
  };
  // Each step on its own: one failing doesn't stop the others.
  const step = async (name: string, fn: () => Promise<void>) => {
    try {
      await fn();
    } catch (err) {
      result.problems.push(`${name}: ${err instanceof Error ? err.message : "failed"}`);
    }
  };
  // Files after their rows; a storage problem is reported, the rows stay removed.
  const removeFiles = async (bucket: typeof WHATSAPP_MEDIA_BUCKET | typeof PORTFOLIO_BUCKET, paths: string[]) => {
    if (!paths.length) return;
    try {
      result.files += await removeStoredFiles(bucket, paths);
    } catch (err) {
      result.problems.push(`files: ${err instanceof Error ? err.message : "storage could not be reached"}`);
    }
  };

  await step("contacts", async () => {
    const deleted = await dbSystem.query<{ id: string }>(
      "select id from public.contacts where deleted_at is not null and deleted_at < $1 order by deleted_at",
      [cutoff],
    );
    // Each contact on its own: one failing doesn't keep the rest.
    for (const { id } of deleted) {
      try {
        // Only if it is still deleted since before the cutoff (a restore may have run meanwhile).
        const counts = await eraseContactData(id, { actorId: null, reason: "retention" }, { deletedBefore: cutoff });
        if (!counts) continue;
        result.contactsErased += 1;
        result.files += counts.files;
        if (counts.filesPending) result.problems.push(`${counts.filesPending} file(s) of erased contact ${id} queued for the next run`);
      } catch (err) {
        result.problems.push(`contact ${id}: ${err instanceof Error ? err.message : "could not be erased"}`);
      }
    }
  });

  await step("messages", async () => {
    const rows = await dbSystem.query<{ media_url: string | null }>(
      "delete from public.whatsapp_messages where deleted_at is not null and deleted_at < $1 returning media_url",
      [cutoff],
    );
    result.messages = rows.length;
    const received = rows
      .map((row) => (row.media_url ? mediaStoragePathFromUrl(row.media_url) : null))
      .filter((path): path is string => path !== null && isInboundMediaPath(path));
    await removeFiles(WHATSAPP_MEDIA_BUCKET, received);
  });

  const deleteOld = (table: string) =>
    dbSystem.execute(`delete from public.${table} where deleted_at is not null and deleted_at < $1`, [cutoff]);
  await step("notes", async () => {
    result.notes = await deleteOld("interactions");
  });
  await step("follow-ups", async () => {
    result.followUps = await deleteOld("follow_ups");
  });
  await step("portfolio updates", async () => {
    const rows = await dbSystem.query<{ file_path: string }>(
      "delete from public.portfolio_updates where deleted_at is not null and deleted_at < $1 returning file_path",
      [cutoff],
    );
    result.portfolioUpdates = rows.length;
    await removeFiles(PORTFOLIO_BUCKET, rows.map((row) => row.file_path));
  });
  // Recipients go with their broadcast (on delete cascade). Header files may be shared, so they stay.
  await step("broadcasts", async () => {
    result.broadcasts = await deleteOld("broadcasts");
  });
  // Broadcasts keep working without their template (template_id is set to null).
  await step("templates", async () => {
    result.templates = await deleteOld("templates");
  });
  // Memberships and access given through the group go with it (on delete cascade).
  await step("groups", async () => {
    result.groups = await deleteOld("groups");
  });

  // erased_contacts keeps its ids (no personal data): a backup of any age can be uploaded and restored.
  await step("erased contacts back after a restore", async () => {
    const { erased, failed } = await reEraseAfterRestore(null);
    result.contactsReErased = erased;
    if (failed) result.problems.push(`${failed} contact(s) back after a restore could not be erased again`);
  });

  await step("files left by earlier erasures", async () => {
    const { removed, left } = await retryPendingFiles();
    result.pendingFilesRemoved = removed;
    result.pendingFilesLeft = left;
    if (left) result.problems.push(`${left} file(s) of erased contacts still could not be removed`);
  });

  await step("activity log", async () => {
    const rows = await dbSystem.query<{ kind: string; removed: string }>("select kind, removed from public.purge_activity_log()");
    for (const { kind, removed } of rows) {
      if (kind === "contact_views") result.logContactViews = Number(removed);
      else if (kind === "other") result.logOther = Number(removed);
      else if (kind === "security") result.logSecurity = Number(removed);
    }
  });

  const { problems, ...counts } = result;
  await logActivitySafe(null, {
    action: "retention.run",
    outcome: problems.length ? "failed" : "success",
    entityType: "retention",
    details: { ...counts, ...(problems.length ? { problems: problems.slice(0, 10) } : {}) },
  });
  return result;
}
