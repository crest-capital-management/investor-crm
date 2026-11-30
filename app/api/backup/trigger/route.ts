import { logActivitySafe } from "@/lib/activity";
import { saveDailyBackup } from "@/lib/backup";
import { schedulerRoute } from "@/lib/scheduler-route";

/** Nightly backup, called by the server's cron job (see azure/SWITCHOVER.md). */
export const POST = schedulerRoute(async () => {
  try {
    const saved = await saveDailyBackup();
    await logActivitySafe(null, {
      action: "backup.create",
      entityType: "backup",
      entityId: saved.path,
      details: { trigger: "nightly", bytes: saved.bytes },
    });
    return { success: true, ...saved };
  } catch (err) {
    await logActivitySafe(null, {
      action: "backup.create",
      outcome: "failed",
      entityType: "backup",
      details: { trigger: "nightly" },
    });
    throw err;
  }
}, "Backup failed");
