import type { Principal } from "@/lib/auth";
import { hasRole, isRole, type Role } from "@/lib/roles";

/**
 * "Who did it" (admin hierarchy step 2): the created_by / sent_by columns from
 * migration 008, and who may change an item.
 */

/** Who added an item, as the screens show it. created_by null = from before tracking. */
export type Attribution = {
  created_by: string | null;
  created_by_name: string | null;
  created_by_role: Role | null;
  /** May the signed-in person edit or delete it? (UI only; the actions check again.) */
  can_modify?: boolean;
};

/**
 * SQL columns giving the name and role of the login in `column`. Always pass it
 * qualified with its table or alias (e.g. "i.created_by"): crm_users has a
 * created_by column of its own, which an unqualified name would pick up.
 * The name is encrypted in crm_users and decrypted by lib/db.ts like any text value;
 * a login without a name shows its email.
 */
export function attributionColumns(column: string, prefix = "created_by"): string {
  return `${column} as ${prefix},
    (select coalesce(nullif(u.name, ''), u.email) from public.crm_users u where u.id = ${column}) as ${prefix}_name,
    (select u.role from public.crm_users u where u.id = ${column}) as ${prefix}_role`;
}

/**
 * The rule for notes, follow-ups and portfolio updates: admins and super admins
 * may change any; a user only the ones they added. Items from before tracking
 * (no creator) count as someone else's.
 */
export function canModifyOwn(principal: Principal, createdBy: string | null): boolean {
  return hasRole(principal.role, "admin") || (createdBy !== null && createdBy === principal.id);
}

/** Adds can_modify to rows that carry created_by, for the signed-in person. */
export function withCanModify<T extends { created_by: string | null; created_by_role?: unknown }>(
  rows: T[],
  principal: Principal,
): Array<T & { can_modify: boolean; created_by_role: Role | null }> {
  return rows.map((row) => ({
    ...row,
    created_by_role: isRole(row.created_by_role) ? row.created_by_role : null,
    can_modify: canModifyOwn(principal, row.created_by),
  }));
}

/** Shown when a user tries to change someone else's item. */
export const NOT_YOURS_ERROR = "You can only change or delete items you added yourself.";
