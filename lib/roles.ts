/**
 * The three roles (admin-hierarchy-plan.md §2), stored on crm_users.role.
 *
 * - super_admin: everything, including logins, roles, settings, backups and
 *   the security log.
 * - admin: sees and works every contact, manages broadcasts, templates,
 *   groups and sections, gives users access (step 4). No settings, backups or
 *   security log.
 * - user: works only the contacts they were given (from step 3).
 *
 * Kept free of server-only imports so client components can use it.
 */
export const ROLES = ["super_admin", "admin", "user"] as const;
export type Role = (typeof ROLES)[number];

const RANK: Record<Role, number> = { user: 0, admin: 1, super_admin: 2 };

export function isRole(value: unknown): value is Role {
  return typeof value === "string" && (ROLES as readonly string[]).includes(value);
}

/** True when `role` is `min` or higher (super_admin > admin > user). */
export function hasRole(role: Role, min: Role): boolean {
  return RANK[role] >= RANK[min];
}

export const ROLE_LABELS: Record<Role, string> = {
  super_admin: "Super admin",
  admin: "Admin",
  user: "User",
};
