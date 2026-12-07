import type { Principal } from "@/lib/auth";
import { db, type Queryable, dbAs } from "@/lib/db";
import { hasRole } from "@/lib/roles";

/**
 * Which contacts the signed-in person may see (admin hierarchy step 3;
 * admin-hierarchy-plan.md §3-4). Super admins and admins see every contact.
 * A user sees the contacts they added and the ones given to them (directly,
 * or through a section, a group or a tag): public.visible_contact_ids(user),
 * migration 008. Every query that reads contacts, or anything hanging off a
 * contact (messages, notes, follow-ups, portfolio updates), goes through one
 * of these helpers.
 *
 * A contact a user can't see is treated as if it doesn't exist ("not found"),
 * so hidden contacts are never revealed.
 */

/** True for roles that see every contact. */
export function seesAllContacts(principal: Principal): boolean {
  return hasRole(principal.role, "admin");
}

/**
 * A SQL condition limiting `column` (a contact id, e.g. "c.id" or
 * "m.contact_id") to the contacts the person may see. "true" for admins.
 */
export function contactScope(principal: Principal, params: unknown[], column = "c.id"): string {
  if (seesAllContacts(principal)) return "true";
  params.push(principal.id);
  return `${column} in (select public.visible_contact_ids($${params.length}::uuid))`;
}

/** May the person see (and work) this contact? False for a hidden or deleted one. */
export async function canSeeContact(principal: Principal, contactId: string, q: Queryable = db): Promise<boolean> {
  if (seesAllContacts(principal)) return true;
  const row = await q.maybeOne(
    "select 1 from public.visible_contact_ids($1::uuid) v where v = $2::uuid",
    [principal.id, contactId],
  );
  return row !== null;
}

/** The ids, out of `ids`, that the person may see (bulk actions, AI helpers). */
export async function filterVisibleContactIds(principal: Principal, ids: string[]): Promise<string[]> {
  if (seesAllContacts(principal) || ids.length === 0) return ids;
  const rows = await dbAs(principal).query<{ id: string }>(
    "select v as id from public.visible_contact_ids($1::uuid) v where v = any($2::uuid[])",
    [principal.id, ids],
  );
  const visible = new Set(rows.map((row) => row.id));
  return ids.filter((id) => visible.has(id));
}

/**
 * A SQL condition limiting `column` (a group id) to the groups the person may
 * see: all for admins; for a user, the groups given to them.
 */
export function groupScope(principal: Principal, params: unknown[], column = "g.id"): string {
  if (seesAllContacts(principal)) return "true";
  params.push(principal.id);
  return `${column} in (select g2.group_id from public.user_access_grants g2 where g2.user_id = $${params.length}::uuid and g2.group_id is not null)`;
}

/** Shown when a user asks for a contact they can't see (same text as a missing one). */
export const CONTACT_NOT_FOUND = "The contact could not be found.";
