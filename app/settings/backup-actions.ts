"use server";

import { revalidatePath } from "next/cache";
import { reEraseInRestore, removeErasedFiles, type FilesToRemove } from "@/lib/contact-erasure";
import { logActivitySafe } from "@/lib/activity";
import { requireActionRole } from "@/lib/auth";
import { minRole } from "@/lib/permissions";
import { confirmPassword } from "@/lib/reauth";
import { STORED_BACKUP_NAME, UPLOADED_BACKUP_NAME, saveDailyBackup, saveSafetyBackup } from "@/lib/backup";
import { RESTORE_TABLES, currentCounts, parseBackupFile, replaceAllData } from "@/lib/restore";
import { createBackupDownloadUrl, downloadBackupFile, listBackupFiles, removeBackupFiles } from "@/lib/storage";

export interface StoredBackup {
  name: string;
  /** YYYY-MM-DD the backup was taken. */
  date: string;
  /** "HH:MM" (UTC) for a safety copy taken just before a restore; null for a nightly backup. */
  beforeRestoreAt: string | null;
  bytes: number;
  /** False for a backup from before package 5 (plain gzip, ages out after 30 days). */
  encrypted: boolean;
}

// The backups container is private, so it is read with the storage account's
// own key, but only after the signed-in owner is confirmed (requireActionAuth).

/** Saved backups, newest first. */
export async function listStoredBackups(): Promise<{ backups?: StoredBackup[]; error?: string }> {
  const { error: authError } = await requireActionRole(minRole("backup.manage"));
  if (authError) return { error: "Unauthorized" };

  let files;
  try {
    // Empty until the first backup creates the container.
    files = await listBackupFiles();
  } catch (err) {
    return { error: err instanceof Error ? err.message : "Could not list the backups." };
  }

  const backups: StoredBackup[] = [];
  for (const file of files) {
    const match = file.name.match(STORED_BACKUP_NAME);
    if (!match) continue;
    backups.push({
      name: file.name,
      date: match[1],
      beforeRestoreAt: match[2] ? `${match[2].slice(0, 2)}:${match[2].slice(2, 4)}` : null,
      bytes: file.bytes,
      encrypted: file.name.endsWith(".enc"),
    });
  }
  // Newest day first; within a day the latest safety copy first, the nightly backup last.
  backups.sort((a, b) =>
    a.date !== b.date ? b.date.localeCompare(a.date) : (b.beforeRestoreAt ?? "").localeCompare(a.beforeRestoreAt ?? ""),
  );
  return { backups: backups.slice(0, 100) };
}

/** A download link for one backup, valid for one minute. */
export async function getBackupDownloadUrl(name: string): Promise<{ url?: string; error?: string }> {
  const { error: authError, userId } = await requireActionRole(minRole("backup.manage"));
  if (authError) return { error: "Unauthorized" };
  if (!STORED_BACKUP_NAME.test(name)) {
    return { error: "Unknown backup." };
  }

  try {
    const url = await createBackupDownloadUrl(name, 60);
    await logActivitySafe(userId, { action: "backup.download", entityType: "backup", entityId: name });
    return { url };
  } catch (err) {
    return { error: err instanceof Error ? err.message : "Could not create the download link." };
  }
}

/** Takes a backup now (same as the nightly one). */
export async function backUpNow(): Promise<{ success?: boolean; error?: string }> {
  const { error: authError, userId } = await requireActionRole(minRole("backup.manage"));
  if (authError) return { error: "Unauthorized" };
  try {
    const saved = await saveDailyBackup();
    await logActivitySafe(userId, {
      action: "backup.create",
      entityType: "backup",
      entityId: saved.path,
      details: { trigger: "manual", bytes: saved.bytes },
    });
    return { success: true };
  } catch (err) {
    await logActivitySafe(userId, {
      action: "backup.create",
      outcome: "failed",
      entityType: "backup",
      details: { trigger: "manual" },
    });
    return { error: err instanceof Error ? err.message : "Backup failed." };
  }
}

export interface RestorePreview {
  exportedAt: string | null;
  tables: Array<{ table: string; label: string; inBackup: number | null; current: number | null }>;
  warnings: string[];
}

function isRestorableName(name: string) {
  return STORED_BACKUP_NAME.test(name) || UPLOADED_BACKUP_NAME.test(name);
}

async function readBackup(name: string) {
  return parseBackupFile(await downloadBackupFile(name));
}

/** Reads a backup and shows what a restore would do. Changes nothing. */
export async function previewRestore(name: string): Promise<{ preview?: RestorePreview; error?: string }> {
  const { error: authError } = await requireActionRole(minRole("backup.manage"));
  if (authError) return { error: "Unauthorized" };
  if (!isRestorableName(name)) return { error: "Unknown backup." };

  try {
    const backup = await readBackup(name);
    const counts = await currentCounts();
    const tables = RESTORE_TABLES.map(({ table, label }) => ({
      table,
      label,
      inBackup: backup.data[table]?.length ?? null,
      current: counts[table],
    }));

    const warnings: string[] = [];
    if ((backup.data.contacts?.length ?? 0) === 0) {
      warnings.push("This backup has no contacts. Restoring it would leave the CRM empty.");
    }
    if (backup.data.broadcast_recipients === undefined) {
      warnings.push("This backup has no broadcast recipients list (older backup); that list will be emptied.");
    }
    if (backup.data.app_settings === undefined) {
      warnings.push("This backup has no settings; your current settings will be kept.");
    }
    if (backup.data.contact_sections === undefined && counts.contact_sections !== null) {
      warnings.push(
        "This backup is from before sections (tabs) existed; your current sections are kept and the restored contacts will have no section. You can move them afterwards.",
      );
    }
    return { preview: { exportedAt: backup.exportedAt, tables, warnings } };
  } catch (err) {
    return { error: err instanceof Error ? err.message : "The backup could not be read." };
  }
}

/**
 * Replaces all CRM data with the backup. A safety backup of the current data is
 * saved first; if that fails, nothing is restored. Logins are not touched.
 */
export async function restoreFromBackup(
  name: string,
  confirmation: string,
  password: string,
): Promise<{ counts?: Record<string, number>; safetyBackup?: string; error?: string }> {
  const { error: authError, userId } = await requireActionRole(minRole("backup.manage"));
  if (authError) return { error: "Unauthorized" };
  if (!isRestorableName(name)) return { error: "Unknown backup." };
  if (confirmation.trim() !== "RESTORE") return { error: 'Type RESTORE to confirm.' };
  // The password again: an open session alone isn't enough to replace all data.
  const passwordProblem = await confirmPassword(userId, password, "restore");
  if (passwordProblem) return { error: passwordProblem };

  let backup;
  try {
    backup = await readBackup(name);
  } catch (err) {
    return { error: err instanceof Error ? err.message : "The backup could not be read." };
  }

  let safetyBackup: string;
  try {
    safetyBackup = await saveSafetyBackup();
  } catch (err) {
    return {
      error: `The safety backup of your current data could not be saved, so nothing was restored. ${
        err instanceof Error ? err.message : ""
      }`.trim(),
    };
  }

  let counts: Record<string, number>;
  // Contacts erased since that backup came back with it: erased again in the same transaction
  // (lib/contact-erasure.ts), so they are never live; if that fails, nothing is restored.
  let reErased = { erased: 0, unlinked: 0 };
  let reErasedFiles = null as FilesToRemove | null; // set inside the transaction
  try {
    counts = await replaceAllData(backup, {
      beforeCommit: async (tx) => {
        const result = await reEraseInRestore(tx, userId);
        reErased = { erased: result.erased, unlinked: result.unlinked };
        reErasedFiles = result.files;
      },
    });
  } catch (err) {
    await logActivitySafe(userId, {
      action: "backup.restore",
      outcome: "failed",
      entityType: "backup",
      entityId: name,
      details: { safetyBackup },
    });
    return {
      error: `The backup could not be restored, and nothing was changed. ${err instanceof Error ? err.message : ""}`.trim(),
    };
  }

  // Their files (a restore brings back rows, not files; anything left is queued for the nightly job).
  if (reErasedFiles) await removeErasedFiles(reErasedFiles).catch(() => undefined);

  await logActivitySafe(userId, {
    action: "backup.restore",
    entityType: "backup",
    entityId: name,
    details: { safetyBackup, exportedAt: backup.exportedAt, counts, reErased },
  });
  if (UPLOADED_BACKUP_NAME.test(name)) {
    await removeBackupFiles([name]).catch(() => undefined);
  }
  revalidatePath("/", "layout");
  return { counts, safetyBackup };
}
