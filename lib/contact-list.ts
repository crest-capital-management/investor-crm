import type { Principal } from "@/lib/auth";
import { contactScope } from "@/lib/access";
import { contactsMatching } from "@/lib/contact-filter";
import { can } from "@/lib/permissions";
import { tagMatch } from "@/lib/pii";
import { sectionCondition } from "@/lib/section-filter";
import { param } from "@/lib/sql";
import { contactIdsVisibleTo } from "@/lib/user-access";

/** The Contacts list's filters, as they appear in the address (?search, ?tags, ?section, ?visible). */
export type ContactListFilters = {
  search: string;
  tags: string[];
  /** A section id, "none" or "all" (lib/section-filter.ts), already checked against the sections. */
  section: string;
  /** "Visible to" (admins and up): a user id, "none", or "" for anyone. */
  visible: string;
};

/** Most recent chat first, like WhatsApp; "id" breaks ties so rows never shuffle between pages. */
export const CONTACT_LIST_ORDER = "c.last_message_at desc nulls last, c.date_saved desc, c.id asc";

/**
 * The SQL condition (alias "c") for the contacts this person may see that match
 * the filters. Shared by the Contacts page and the "every matching id" action,
 * so both always agree. `visible` comes back empty when it was ignored (a user,
 * or an unknown choice).
 */
export async function contactListWhere(
  principal: Principal,
  filters: ContactListFilters,
): Promise<{ where: string; params: unknown[]; visible: string }> {
  const params: unknown[] = [];
  // Users see only their contacts (lib/access.ts); admins all.
  const conditions = ["c.deleted_at is null", contactScope(principal, params)];
  const inSectionSql = sectionCondition(filters.section, params);
  if (inSectionSql) conditions.push(inSectionSql);
  let visible = "";
  if (filters.visible && can(principal.role, "access.manage")) {
    const ids = await contactIdsVisibleTo(filters.visible);
    if (ids) {
      visible = filters.visible;
      conditions.push(`c.id = any(${param(params, ids)}::uuid[])`);
    }
  }
  if (filters.tags.length > 0) conditions.push(tagMatch("c.", params, filters.tags));
  if (filters.search) {
    // Name and phone are encrypted: the search runs on the decrypted values, then filters by id.
    const matches = await contactsMatching(conditions.join(" and "), params, filters.search);
    conditions.push(`c.id = any(${param(params, matches.map((row) => row.id))}::uuid[])`);
  }
  return { where: conditions.join(" and "), params, visible };
}
