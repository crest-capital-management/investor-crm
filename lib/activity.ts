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
  // Too many requests (lib/rate-limit.ts)
  "security.rate_limited",
  // Logins (added or removed by the azure/ scripts)
  "user.create",
  "user.password_reset",
  "user.delete",
  // Logins and roles (Users page)
  "user.role_change",
  "user.disable",
  "user.enable",
  "user.sessions_revoked",
  // Which contacts a user may see
  "access.grant",
  "access.revoke",
  "access.copy",
  // Backups and data leaving the CRM
  "backup.create",
  "backup.download",
  "backup.upload",
  "backup.restore",
  "export.contacts",
  "export.activity",
  "export.broadcast",
  // Contacts
  "contact.create",
  "contact.update",
  "contact.view",
  "contact.tags_change",
  "contact.score_set",
  "contact.delete",
  "contact.erased",
  "contact.import",
  "contact.bulk_tags",
  "contact.bulk_update",
  "contact.section_move",
  // Notes, follow-ups, portfolio updates
  "note.create",
  "note.update",
  "note.delete",
  "follow_up.create",
  "follow_up.complete",
  "follow_up.update",
  "follow_up.delete",
  "portfolio.create",
  "portfolio.delete",
  // WhatsApp (one contact)
  "message.send",
  "message.template_send",
  "message.media_send",
  "message.resend",
  // Groups, sections, templates
  "group.create",
  "group.update",
  "group.delete",
  "group.members",
  "section.create",
  "section.rename",
  "section.delete",
  "template.create",
  "template.update",
  "template.delete",
  "template.sync",
  // Broadcasts
  "broadcast.create",
  "broadcast.send",
  "broadcast.schedule",
  "broadcast.delete",
  // Settings
  "settings.update",
  // Nightly retention job (lib/retention.ts)
  "retention.run",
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

// contact.view is logged at most once per person, per contact, per 15 minutes
// (kept in memory, like the login lockout; a restart only means one extra entry).
const VIEW_THROTTLE_MS = 15 * 60 * 1000;
const lastViews = new Map<string, number>();

/** Records that someone opened a contact (throttled; never blocks the page). */
export async function logContactView(actorId: string, contactId: string): Promise<void> {
  const key = `${actorId}:${contactId}`;
  const now = Date.now();
  if (now - (lastViews.get(key) ?? 0) < VIEW_THROTTLE_MS) return;
  lastViews.set(key, now);
  if (lastViews.size > 5000) {
    for (const [k, at] of lastViews) if (now - at >= VIEW_THROTTLE_MS) lastViews.delete(k);
  }
  await logActivitySafe(actorId, { action: "contact.view", entityType: "contact", entityId: contactId, contactId });
}

/** Writes one entry; a failure is reported in the server log and never reaches the user. */
export async function logActivitySafe(actorId: string | null, entry: ActivityEntry): Promise<void> {
  try {
    await logActivity(actorId, entry);
  } catch (err) {
    console.error(`[activity] could not log ${entry.action}:`, err instanceof Error ? err.message : err);
  }
}
