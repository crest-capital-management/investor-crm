// scope: admin-only: used by the Users & access screens and the contact Access card (access.manage).
import { dbSystem } from "@/lib/db";
import { tagHash } from "@/lib/pii";
import { NOT_VISIBLE_TO_ANY } from "@/lib/access-choice";
import { TAG_OPTIONS } from "@/lib/tags";

/**
 * Reading access grants (public.user_access_grants, migration 008) in plain
 * words: what a user was given, which contacts that adds up to, and why each
 * one is visible (admin hierarchy step 4). The rule itself lives in one place,
 * public.visible_contact_ids(); this file only explains it.
 */

export type AccessUser = { id: string; name: string | null; email: string };

/** One reason a user sees a contact. `grantId` is set for a direct grant (removable from the contact). */
export type AccessReason = { kind: "own" | "contact" | "section" | "group" | "tag"; label: string; grantId?: string };

export type ContactAccessEntry = { user: AccessUser; reasons: AccessReason[] };

export type UserGrant = {
  id: string;
  type: "contact" | "section" | "group" | "tag";
  /** The contact, section, group or tag name ("(removed)" when it no longer exists). */
  label: string;
  /** Contact grants: the contact's id, for a link. */
  contactId: string | null;
  /**
   * What was given, as the Access page's pickers identify it: the section or
   * group id, the tag name, the contact id. Null for a tag no longer in the list.
   * Compared by this, never by the label (two sections may share a name).
   */
  targetId: string | null;
  grantedAt: string;
  grantedBy: string | null;
};

export type VisibleContact = { id: string; name: string; phone: string | null; reasons: AccessReason[] };

/** tag hash -> tag name, for the fixed tag list. */
function tagNames(): Map<string, string> {
  return new Map(TAG_OPTIONS.map((tag) => [tagHash(tag)!, tag]));
}

type ReasonColumns = {
  own: boolean;
  direct_grant_id: string | null;
  sections: string[] | null;
  groups: string[] | null;
  tag_hashes: string[] | null;
};

// For a contact `c` and a user id `$1`-style placeholder `u`: why the user sees it.
const reasonColumns = (u: string) => `
  (c.created_by = ${u}) as own,
  (select g.id from public.user_access_grants g where g.user_id = ${u} and g.contact_id = c.id limit 1) as direct_grant_id,
  array(select s.name from public.user_access_grants g join public.contact_sections s on s.id = g.section_id
         where g.user_id = ${u} and g.section_id = c.section_id) as sections,
  array(select gr.name from public.user_access_grants g
          join public.groups gr on gr.id = g.group_id
          join public.contact_groups cg on cg.group_id = g.group_id and cg.contact_id = c.id
         where g.user_id = ${u}) as groups,
  array(select g.tag_hash from public.user_access_grants g
         where g.user_id = ${u} and g.tag_hash = any (c.tag_hashes)) as tag_hashes`;

function reasonsFrom(row: ReasonColumns, tags: Map<string, string>): AccessReason[] {
  const reasons: AccessReason[] = [];
  if (row.own) reasons.push({ kind: "own", label: "Added by them" });
  if (row.direct_grant_id) reasons.push({ kind: "contact", label: "Given directly", grantId: row.direct_grant_id });
  for (const name of row.sections ?? []) reasons.push({ kind: "section", label: `Section: ${name}` });
  for (const name of row.groups ?? []) reasons.push({ kind: "group", label: `Group: ${name}` });
  for (const hash of row.tag_hashes ?? []) reasons.push({ kind: "tag", label: `Tag: ${tags.get(hash) ?? "a tag"}` });
  return reasons;
}

/** Which users (role user, switched on) can see a contact, and why. */
export async function accessReasonsForContact(contactId: string): Promise<ContactAccessEntry[]> {
  const rows = await dbSystem.query<AccessUser & ReasonColumns>(
    `select u.id, u.name, u.email, ${reasonColumns("u.id")}
       from public.crm_users u
       cross join public.contacts c
      where c.id = $1 and c.deleted_at is null
        and u.role = 'user' and u.status = 'active'
        and c.id in (select public.visible_contact_ids(u.id))
      order by u.email`,
    [contactId],
  );
  const tags = tagNames();
  return rows.map((row) => ({
    user: { id: row.id, name: row.name, email: row.email },
    reasons: reasonsFrom(row, tags),
  }));
}

/** Everything a user was given, newest first. */
export async function loadUserGrants(userId: string): Promise<UserGrant[]> {
  const rows = await dbSystem.query<{
    id: string;
    contact_id: string | null;
    section_id: string | null;
    group_id: string | null;
    tag_hash: string | null;
    granted_at: string;
    granted_by_name: string | null;
    granted_by_email: string | null;
    contact_name: string | null;
    contact_deleted: boolean | null;
    section_name: string | null;
    group_name: string | null;
    group_deleted: boolean | null;
  }>(
    `select g.id, g.contact_id, g.section_id, g.group_id, g.tag_hash, g.granted_at,
            b.name as granted_by_name, b.email as granted_by_email,
            c.name as contact_name, c.deleted_at is not null as contact_deleted,
            s.name as section_name,
            gr.name as group_name, gr.deleted_at is not null as group_deleted
       from public.user_access_grants g
       left join public.crm_users b on b.id = g.granted_by
       left join public.contacts c on c.id = g.contact_id
       left join public.contact_sections s on s.id = g.section_id
       left join public.groups gr on gr.id = g.group_id
      where g.user_id = $1
      order by g.granted_at desc, g.id`,
    [userId],
  );
  const tags = tagNames();
  return rows.map((row) => {
    const type: UserGrant["type"] = row.contact_id ? "contact" : row.section_id ? "section" : row.group_id ? "group" : "tag";
    let label: string;
    if (type === "contact") label = row.contact_deleted ? `${row.contact_name ?? "Contact"} (deleted)` : (row.contact_name ?? "Contact");
    else if (type === "section") label = row.section_name ?? "(removed section)";
    else if (type === "group") label = row.group_deleted ? `${row.group_name ?? "Group"} (deleted)` : (row.group_name ?? "(removed group)");
    else label = tags.get(row.tag_hash ?? "") ?? "(a tag no longer in the list)";
    const targetId =
      type === "contact"
        ? row.contact_id
        : type === "section"
          ? row.section_id
          : type === "group"
            ? row.group_id
            : (tags.get(row.tag_hash ?? "") ?? null);
    return {
      id: row.id,
      type,
      label,
      contactId: type === "contact" && !row.contact_deleted ? row.contact_id : null,
      targetId,
      grantedAt: row.granted_at,
      grantedBy: row.granted_by_name || row.granted_by_email,
    };
  });
}

/** Every contact a user can see, with why (the "can see N contacts" preview). */
export async function loadVisibleContacts(userId: string): Promise<VisibleContact[]> {
  const rows = await dbSystem.query<{ id: string; name: string | null; phone: string | null } & ReasonColumns>(
    `select c.id, c.name, c.phone, ${reasonColumns("$1::uuid")}
       from public.contacts c
      where c.id in (select public.visible_contact_ids($1::uuid))`,
    [userId],
  );
  const tags = tagNames();
  return rows
    .map((row) => ({ id: row.id, name: row.name || "Unnamed contact", phone: row.phone, reasons: reasonsFrom(row, tags) }))
    .sort((a, b) => a.name.localeCompare(b.name, "en", { sensitivity: "base" }));
}

/** The people the Contacts list can be filtered by ("Visible to"): active accounts with the user role. */
export async function listAccessUsers(): Promise<{ id: string; label: string }[]> {
  const rows = await dbSystem.query<AccessUser>(
    `select id, name, email from public.crm_users where role = 'user' and status = 'active' order by coalesce(nullif(name, ''), email)`,
  );
  return rows.map((row) => ({ id: row.id, label: row.name || row.email }));
}

/**
 * Contact ids for the "Visible to" filter: what one user can see, or (for
 * NOT_VISIBLE_TO_ANY) the active contacts no user can see yet. Null when the
 * value is not a user id, so a hand-typed address is ignored.
 */
export async function contactIdsVisibleTo(choice: string): Promise<string[] | null> {
  if (choice === NOT_VISIBLE_TO_ANY) {
    const rows = await dbSystem.query<{ id: string }>(
      `select c.id from public.contacts c where c.deleted_at is null
       except
       select public.visible_contact_ids(u.id) from public.crm_users u where u.role = 'user' and u.status = 'active'`,
    );
    return rows.map((row) => row.id);
  }
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(choice)) return null;
  const rows = await dbSystem.query<{ id: string }>(
    `select public.visible_contact_ids(u.id) as id from public.crm_users u where u.id = $1::uuid and u.role = 'user'`,
    [choice],
  );
  return rows.map((row) => row.id);
}
