import { hasRole, type Role } from "@/lib/roles";

/**
 * What each role may do: the matrix in admin-hierarchy-plan.md §2, in one
 * place. Pages, server actions and buttons all ask `can(role, capability)`.
 * Hiding a button is only cosmetic; the server-side check is what counts.
 *
 * This covers the role-only rules. Rules that depend on which contacts a user
 * may see (their own notes, their visible contacts) come with contact
 * filtering in step 3.
 */
const MIN_ROLE = {
  // Super admin only
  "settings.manage": "super_admin", // Settings page: reminder email, notification bell
  "backup.manage": "super_admin", // back up, download, upload, restore
  "security_log.view": "super_admin",
  "users.manage": "super_admin", // add logins, change roles, reset passwords, switch off, sign out everywhere
  "contacts.erase": "super_admin", // erase a contact for good (a person asking to be forgotten)

  // Admin and up
  "contacts.export": "admin",
  "contacts.delete": "admin",
  "contacts.import": "admin", // import and update from file
  "contacts.bulk_edit": "admin", // bulk tags, move to section
  "groups.manage": "admin", // create, rename, delete, membership
  "sections.manage": "admin", // create, rename, delete
  "broadcasts.manage": "admin",
  "templates.manage": "admin", // create, edit, delete, sync from Meta
  "unknown_numbers.view": "admin", // messages from numbers that aren't saved as contacts
  "users.view": "admin", // the Users page (admins: read-only list)
  "team.view": "admin", // everyone's activity (users: only their own, "My activity")
  "team.export": "admin", // activity as CSV
  "access.manage": "admin", // give users contacts, sections, groups or tags (admins: users only)
} as const satisfies Record<string, Role>;

export type Capability = keyof typeof MIN_ROLE;

export function can(role: Role, capability: Capability): boolean {
  return hasRole(role, MIN_ROLE[capability]);
}

/** The lowest role that has a capability (for requireRole / requireActionRole). */
export function minRole(capability: Capability): Role {
  return MIN_ROLE[capability];
}
