import { headers } from "next/headers";
import { db, type Queryable } from "@/lib/db";
import { blindIndex, encryptField, encryptJson } from "@/lib/encryption";
import { clientIpFromForwardedFor } from "@/lib/login-rate-limit";
import { currentRole } from "@/lib/session";

/**
 * The activity log (TSK-38 package 8; azure/migrations/007_activity_log.sql):
 * who did what, when, from where. Every entry goes through this file.
 *
 * - `details` (JSON) and the IP address are stored encrypted; `ip_hash` groups
 *   entries from one address without revealing it.
 * - The table is append-only (a database trigger refuses changes); nothing in
 *   the app edits or deletes entries.
 * - Two ways to write:
 *   logActivity(..., tx) inside a data change's transaction: if the entry can't
 *   be written, the change is rolled back too.
 *   logActivitySafe(...) for sign-ins and other events where the log must never
 *   block the user: a failure only goes to the server log.
 */

export const ACTIVITY_ACTIONS = [
  // Signing in and out
  "auth.login",
  "auth.login_failed",
  "auth.login_blocked",
  "auth.code_sent",
  "auth.logout",
  "auth.password_changed",
  "auth.reauth_failed",
  // Logins (added or removed by the azure/ scripts)
  "user.create",
  "user.password_reset",
  "user.delete",
  // Backups and data leaving the CRM
  "backup.create",
  "backup.download",
  "backup.upload",
  "backup.restore",
  "export.contacts",
  // Contacts
  "contact.delete",
  "contact.import",
  "contact.bulk_tags",
  "contact.bulk_update",
  "contact.section_move",
  // Broadcasts
  "broadcast.send",
  "broadcast.schedule",
  "broadcast.delete",
  // Settings
  "settings.update",
] as const;

export type ActivityAction = (typeof ACTIVITY_ACTIONS)[number];
export type ActivityOutcome = "success" | "denied" | "failed";

export interface ActivityEntry {
  action: ActivityAction;
  outcome?: ActivityOutcome;
  entityType?: string;
  entityId?: string | null;
  contactId?: string | null;
  /** Stored encrypted. Keep it small: ids, counts, reasons; never message text. */
  details?: Record<string, unknown>;
  /** Where the request came from. Read from the current request when left out. */
  request?: RequestInfo;
}

export interface RequestInfo {
  ip: string | null;
  userAgent: string | null;
}

const MAX_USER_AGENT = 300;

/** The caller's address and browser, from the current request (empty outside one, e.g. a script). */
export async function currentRequestInfo(): Promise<RequestInfo> {
  try {
    const h = await headers();
    return { ip: clientIpFromForwardedFor(h.get("x-forwarded-for")), userAgent: h.get("user-agent") };
  } catch {
    return { ip: null, userAgent: null };
  }
}

/** The same from a plain headers object (NextAuth's authorize gets one). */
export function requestInfoFromHeaders(raw: Record<string, unknown> | undefined): RequestInfo {
  const pick = (name: string) => (typeof raw?.[name] === "string" ? (raw[name] as string) : null);
  return { ip: clientIpFromForwardedFor(pick("x-forwarded-for")), userAgent: pick("user-agent") };
}

/**
 * Writes one entry. Throws if it can't, so a data change in the same
 * transaction (`q`) is rolled back with it.
 */
export async function logActivity(actorId: string | null, entry: ActivityEntry, q: Queryable = db): Promise<void> {
  const request = entry.request ?? (await currentRequestInfo());
  // The role at the time, so history stays right after a role change.
  const actorRole = actorId ? await currentRole(actorId) : null;
  await q.execute(
    `insert into public.activity_log
       (actor_id, actor_role, action, entity_type, entity_id, contact_id, outcome, details, ip_hash, ip, user_agent)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
    [
      actorId,
      actorRole,
      entry.action,
      entry.entityType ?? null,
      entry.entityId ?? null,
      entry.contactId ?? null,
      entry.outcome ?? "success",
      entry.details && Object.keys(entry.details).length ? encryptJson(entry.details) : null,
      blindIndex("ip", request.ip),
      encryptField(request.ip),
      request.userAgent ? request.userAgent.slice(0, MAX_USER_AGENT) : null,
    ],
  );
}

/** Writes one entry; a failure is reported in the server log and never reaches the user. */
export async function logActivitySafe(actorId: string | null, entry: ActivityEntry): Promise<void> {
  try {
    await logActivity(actorId, entry);
  } catch (err) {
    console.error(`[activity] could not log ${entry.action}:`, err instanceof Error ? err.message : err);
  }
}
