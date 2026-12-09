import { runRetention } from "@/lib/retention";
import { schedulerRoute } from "@/lib/scheduler-route";

/** Nightly removal of expired data (lib/retention.ts); called at 03:30 IST by the server's cron job, after the backup. */
export const POST = schedulerRoute(runRetention, "Failed to remove expired data");
