"use server";

// scope: admin-only: every action here needs access.manage (admins and super admins).
import { logActivity } from "@/lib/activity";
import { requireActionRole } from "@/lib/auth";
import { contactScope } from "@/lib/access";
import { contactsMatching } from "@/lib/contact-filter";
import { type Queryable, dbAs, dbSystem } from "@/lib/db";
import { minRole } from "@/lib/permissions";
import { tagHash } from "@/lib/pii";
import { TAG_OPTIONS } from "@/lib/tags";
import { accessReasonsForContact, type ContactAccessEntry, type AccessUser } from "@/lib/user-access";
import { hasInvalidId, INVALID_ID_ERROR } from "@/lib/validate";

/**
 * Giving users access to contacts (admin hierarchy step 4;
 * admin-hierarchy-plan.md §3, §6.1-6.2). Admins and super admins only. Access
 * is only for logins with the "user" role (admins already see everything) that
 * are switched on. Every change is logged (access.*), one entry per user.
 */

export type GrantType = "contact" | "section" | "group" | "tag";
const GRANT_TYPES: GrantType[] = ["contact", "section", "group", "tag"];

// A bulk "Give access…" on every contact in the CRM stays well under this.
const MAX_ITEMS = 20_000;
const MAX_USERS = 50;

const ONLY_USERS = "Access can only be given to logins with the User role that are switched on (admins already see everything).";

type Result<T = object> = ({ success: true } & T) | { error: string };

async function authorise() {
  const { error, principal } = await requireActionRole(minRole("access.manage"));
  return error ? null : principal;
}

/** The logins that can be given access: active users (not admins), for the pickers. */
export async function listAccessUsers(): Promise<Result<{ users: AccessUser[] }>> {
  if (!(await authorise())) return { error: "Unauthorized" };
  try {
    const users = await dbSystem.query<AccessUser>(
      "select id, name, email from public.crm_users where role = 'user' and status = 'active' order by email",
    );
    return { success: true, users };
  } catch (err) {
    console.error("[access] could not list users:", err instanceof Error ? err.message : err);
    return { error: "The users could not be loaded." };
  }
}

/**
 * True when every id is an active login with the user role. The logins are
 * locked (for share) until the transaction ends, so switching one off or
 * making it an admin (which remove its access, app/users/actions.ts) waits
 * for the grant instead of running in between and leaving access behind.
 */
async function allAreActiveUsers(q: Queryable, userIds: string[]): Promise<boolean> {
  const rows = await q.query<{ id: string }>(
    `select id from public.crm_users
      where id = any($1::uuid[]) and role = 'user' and status = 'active'
      order by id
        for share`,
    [userIds],
  );
  return rows.length === userIds.length;
}

/** The targets that exist, as the values stored in the grant's column. */
async function existingTargets(q: Queryable, type: GrantType, items: string[]): Promise<string[]> {
  if (type === "tag") {
    return items.filter((tag) => TAG_OPTIONS.includes(tag)).map((tag) => tagHash(tag)!);
  }
  const sql = {
    contact: "select id from public.contacts where id = any($1::uuid[]) and deleted_at is null",
    section: "select id from public.contact_sections where id = any($1::uuid[])",
    group: "select id from public.groups where id = any($1::uuid[]) and deleted_at is null",
  }[type];
  return (await q.query<{ id: string }>(sql, [items])).map((row) => row.id);
}

const COLUMN: Record<GrantType, string> = {
  contact: "contact_id",
  section: "section_id",
  group: "group_id",
  tag: "tag_hash",
};

/**
 * Gives each of `userIds` access to `items` (contact, section or group ids, or
 * tag names). Access already given is left as it is.
 */
export async function grantAccess(
  userIds: string[],
  type: GrantType,
  items: string[],
): Promise<Result<{ added: number }>> {
  const principal = await authorise();
  if (!principal) return { error: "Unauthorized" };
  if (!GRANT_TYPES.includes(type)) return { error: INVALID_ID_ERROR };
  if (!Array.isArray(userIds) || !Array.isArray(items)) return { error: INVALID_ID_ERROR };
  const users = [...new Set(userIds)];
  const targets = [...new Set(items)];
  if (users.length === 0) return { error: "Choose at least one user." };
  if (targets.length === 0) return { error: "Nothing was chosen to give." };
  if (users.length > MAX_USERS || targets.length > MAX_ITEMS) return { error: "Too many at once. Please give access in smaller parts." };
  if (hasInvalidId(users) || (type !== "tag" && hasInvalidId(targets))) return { error: INVALID_ID_ERROR };
  if (type === "tag" && !targets.every((tag) => typeof tag === "string")) return { error: INVALID_ID_ERROR };

  try {
    return await dbSystem.tx(async (tx) => {
      if (!(await allAreActiveUsers(tx, users))) return { error: ONLY_USERS };
      const values = await existingTargets(tx, type, targets);
      if (values.length === 0) return { error: "What you chose no longer exists." };
      let added = 0;
      for (const userId of users) {
        const column = COLUMN[type];
        const count = await tx.execute(
          `insert into public.user_access_grants (user_id, ${column}, granted_by)
           select $1::uuid, v, $3::uuid from unnest($2::${type === "tag" ? "text" : "uuid"}[]) v
           on conflict do nothing`,
          [userId, values, principal.id],
        );
        added += count;
        await logActivity(
          principal.id,
          {
            action: "access.grant",
            entityType: "user",
            entityId: userId,
            contactId: type === "contact" && values.length === 1 ? values[0] : null,
            details: {
              type,
              chosen: values.length,
              added: count,
              ...(type === "section" && values.length === 1 ? { sectionId: values[0] } : {}),
              ...(type === "tag" ? { tags: targets.filter((tag) => TAG_OPTIONS.includes(tag)) } : {}),
            },
          },
          tx,
        );
      }
      return { success: true as const, added };
    });
  } catch (err) {
    console.error("[access] could not give access:", err instanceof Error ? err.message : err);
    return { error: "Access could not be given. Please try again." };
  }
}

/** Removes access grants by id (from a user's Access page or a contact's Access card). */
export async function revokeAccess(grantIds: string[]): Promise<Result<{ removed: number }>> {
  const principal = await authorise();
  if (!principal) return { error: "Unauthorized" };
  if (!Array.isArray(grantIds) || grantIds.length === 0 || grantIds.length > MAX_ITEMS || hasInvalidId(grantIds)) {
    return { error: INVALID_ID_ERROR };
  }

  try {
    return await dbSystem.tx(async (tx) => {
      const removed = await tx.query<{ user_id: string; contact_id: string | null; section_id: string | null; group_id: string | null }>(
        "delete from public.user_access_grants where id = any($1::uuid[]) returning user_id, contact_id, section_id, group_id",
        [grantIds],
      );
      const byUser = new Map<string, typeof removed>();
      for (const row of removed) byUser.set(row.user_id, [...(byUser.get(row.user_id) ?? []), row]);
      for (const [userId, rows] of byUser) {
        const types = [...new Set(rows.map((r) => (r.contact_id ? "contact" : r.section_id ? "section" : r.group_id ? "group" : "tag")))];
        await logActivity(
          principal.id,
          {
            action: "access.revoke",
            entityType: "user",
            entityId: userId,
            contactId: rows.length === 1 ? rows[0].contact_id : null,
            details: {
              types,
              removed: rows.length,
              ...(rows.length === 1 && rows[0].section_id ? { sectionId: rows[0].section_id } : {}),
            },
          },
          tx,
        );
      }
      return { success: true as const, removed: removed.length };
    });
  } catch (err) {
    console.error("[access] could not remove access:", err instanceof Error ? err.message : err);
    return { error: "Access could not be removed. Please try again." };
  }
}

/** Gives `toUserId` every grant `fromUserId` has (onboarding a teammate). Existing grants stay. */
export async function copyAccess(fromUserId: string, toUserId: string): Promise<Result<{ added: number }>> {
  const principal = await authorise();
  if (!principal) return { error: "Unauthorized" };
  if (hasInvalidId(fromUserId, toUserId)) return { error: INVALID_ID_ERROR };
  if (fromUserId === toUserId) return { error: "Choose a different user to copy from." };

  try {
    return await dbSystem.tx(async (tx) => {
      if (!(await allAreActiveUsers(tx, [toUserId]))) return { error: ONLY_USERS };
      const from = await tx.maybeOne("select 1 from public.crm_users where id = $1 and role = 'user'", [fromUserId]);
      if (!from) return { error: "Access can only be copied from another login with the User role." };
      const added = await tx.execute(
        `insert into public.user_access_grants (user_id, contact_id, section_id, group_id, tag_hash, granted_by)
         select $2::uuid, contact_id, section_id, group_id, tag_hash, $3::uuid
           from public.user_access_grants where user_id = $1
         on conflict do nothing`,
        [fromUserId, toUserId, principal.id],
      );
      await logActivity(
        principal.id,
        { action: "access.copy", entityType: "user", entityId: toUserId, details: { fromUser: fromUserId, added } },
        tx,
      );
      return { success: true as const, added };
    });
  } catch (err) {
    console.error("[access] could not copy access:", err instanceof Error ? err.message : err);
    return { error: "Access could not be copied. Please try again." };
  }
}

/** Who (of the users) can see a contact, and why. For the Access card on a contact. */
export async function getContactAccess(contactId: string): Promise<Result<{ entries: ContactAccessEntry[] }>> {
  if (!(await authorise())) return { error: "Unauthorized" };
  if (hasInvalidId(contactId)) return { error: INVALID_ID_ERROR };
  try {
    return { success: true, entries: await accessReasonsForContact(contactId) };
  } catch (err) {
    console.error("[access] could not load a contact's access:", err instanceof Error ? err.message : err);
    return { error: "Access could not be loaded." };
  }
}

// More than any team will have; the Users page sends its active users at once.
const MAX_COUNT_USERS = 500;

/**
 * How many contacts each of `userIds` can see, for the Users page's "Can see"
 * column. Loaded by the browser after the page shows (components/users/
 * visible-counts.tsx), so the list itself never waits for it: each count runs
 * public.visible_contact_ids(), which reads contacts, grants and group
 * memberships. A time limit keeps a slow count from holding a connection.
 */
export async function getVisibleContactCounts(userIds: string[]): Promise<Result<{ counts: Record<string, number> }>> {
  if (!(await authorise())) return { error: "Unauthorized" };
  if (!Array.isArray(userIds) || userIds.length > MAX_COUNT_USERS || hasInvalidId(userIds)) return { error: INVALID_ID_ERROR };
  const ids = [...new Set(userIds)];
  if (ids.length === 0) return { success: true, counts: {} };
  try {
    const rows = await dbSystem.tx(async (tx) => {
      await tx.execute("set local statement_timeout = '15s'");
      return tx.query<{ id: string; n: number }>(
        `select u.id, (select count(*)::int from public.visible_contact_ids(u.id)) as n
           from public.crm_users u
          where u.id = any($1::uuid[]) and u.role = 'user' and u.status = 'active'`,
        [ids],
      );
    });
    return { success: true, counts: Object.fromEntries(rows.map((row) => [row.id, row.n])) };
  } catch (err) {
    console.error("[access] could not count visible contacts:", err instanceof Error ? err.message : err);
    return { error: "The counts could not be loaded." };
  }
}

const SEARCH_LIMIT = 20;

/** Contacts matching a search (name, phone, email, company), for the Access page's "give a contact". */
export async function searchContactsForAccess(
  term: string,
): Promise<Result<{ contacts: Array<{ id: string; name: string; phone: string | null }> }>> {
  const principal = await authorise();
  if (!principal) return { error: "Unauthorized" };
  const search = typeof term === "string" ? term.trim().slice(0, 100) : "";
  if (search.length < 2) return { success: true, contacts: [] };
  try {
    // Names are encrypted: matched after reading. (contactScope is "true" here: only admins get this far.)
    const params: unknown[] = [];
    const rows = await contactsMatching(`c.deleted_at is null and ${contactScope(principal, params)}`, params, search);
    return {
      success: true,
      contacts: rows.slice(0, SEARCH_LIMIT).map((row) => ({ id: row.id, name: row.name || "Unnamed contact", phone: row.phone })),
    };
  } catch (err) {
    console.error("[access] could not search contacts:", err instanceof Error ? err.message : err);
    return { error: "The search did not work. Please try again." };
  }
}
