"use server";

import crypto from "node:crypto";
import bcrypt from "bcryptjs";
import { logActivity } from "@/lib/activity";
import { requireActionRole, type Principal } from "@/lib/auth";
import { isUniqueViolation, type Queryable, dbAs, dbSystem } from "@/lib/db";
import { encryptField } from "@/lib/encryption";
import { newPasswordProblem } from "@/lib/password-rules";
import { minRole } from "@/lib/permissions";
import { isRole, ROLE_LABELS, type Role } from "@/lib/roles";
import { forgetSessionCache } from "@/lib/session";
import { hasInvalidId, INVALID_ID_ERROR, isValidEmail } from "@/lib/validate";

/**
 * Logins and roles, from the Users page (admin hierarchy step 4;
 * admin-hierarchy-plan.md §5-6.1). Super admins only. Rules checked here, on
 * the server, whatever the page shows:
 *   - nobody changes their own role, switches themselves off or resets their
 *     own password here (My Profile is for that);
 *   - there is always at least one active super admin;
 *   - logins are switched off, never deleted, so their history keeps a name
 *     (azure/delete-user.mjs stays for erasure).
 * Every change is logged (user.*) in the same transaction, and this server
 * forgets its cached copy of the account at once (lib/session.ts), so a new
 * role or a switched-off login takes effect on the person's next click.
 */

type Result = { success: true } | { error: string };

const MAX_NAME_LENGTH = 100;
const NOT_YOURSELF = "You can't do this to your own login. Ask another super admin.";
const LAST_SUPER_ADMIN = "This is the only active super admin. Make someone else a super admin first.";
const NO_SUCH_USER = "That login could not be found.";

type Target = { id: string; email: string; role: Role; status: "active" | "disabled" };

/**
 * The login to change, locked for this transaction. The active super admins are
 * locked first, always in the same order, so two super admins changing two
 * different super admins at once wait for each other instead of deadlocking,
 * and together they can't leave none.
 */
async function lockTarget(tx: Queryable, userId: string): Promise<Target | null> {
  await lockSuperAdmins(tx);
  const row = await tx.maybeOne<Target>(
    "select id, email, role, status from public.crm_users where id = $1 for update",
    [userId],
  );
  return row && isRole(row.role) ? row : null;
}

/** Locks every active super admin, in id order; returns their ids. */
async function lockSuperAdmins(tx: Queryable): Promise<string[]> {
  const rows = await tx.query<{ id: string }>(
    "select id from public.crm_users where role = 'super_admin' and status = 'active' order by id for update",
  );
  return rows.map((row) => row.id);
}

/** True when another active super admin than `userId` exists (already locked by lockTarget). */
async function anotherSuperAdmin(tx: Queryable, userId: string): Promise<boolean> {
  return (await lockSuperAdmins(tx)).some((id) => id !== userId);
}

/** Checks the caller is a super admin and the target is someone else: the caller, or what is wrong. */
async function authorise(userId: unknown): Promise<Principal | string> {
  const { error, principal } = await requireActionRole(minRole("users.manage"));
  if (error) return "Unauthorized";
  if (typeof userId !== "string" || hasInvalidId(userId)) return INVALID_ID_ERROR;
  if (userId === principal.id) return NOT_YOURSELF;
  return principal;
}

function failed(what: string, err: unknown): { error: string } {
  console.error(`[users] could not ${what}:`, err instanceof Error ? err.message : err);
  return { error: `Could not ${what}. Please try again.` };
}

/**
 * Adds a login with a temporary password. The person signs in with it (and the
 * emailed code) and must choose their own password before doing anything else.
 */
export async function createUser(input: {
  email: string;
  name: string;
  role: string;
  password: string;
}): Promise<{ success: true; id: string } | { error: string }> {
  const { error, principal } = await requireActionRole(minRole("users.manage"));
  if (error) return { error: "Unauthorized" };

  const email = typeof input?.email === "string" ? input.email.trim().toLowerCase() : "";
  const name = typeof input?.name === "string" ? input.name.trim() : "";
  if (!isValidEmail(email) || email.length > 254) return { error: "Enter a valid email address." };
  if (name.length > MAX_NAME_LENGTH) return { error: `The name can be at most ${MAX_NAME_LENGTH} characters.` };
  if (!isRole(input?.role)) return { error: "Choose a role." };
  const passwordProblem = newPasswordProblem(input?.password);
  if (passwordProblem) return { error: passwordProblem };

  const id = crypto.randomUUID();
  try {
    const hash = await bcrypt.hash(input.password, 12);
    await dbSystem.tx(async (tx) => {
      await tx.execute(
        `insert into public.crm_users (id, email, name, password_hash, role, must_change_password, created_by)
         values ($1, $2, $3, $4, $5, true, $6)`,
        [id, email, encryptField(name || null), hash, input.role, principal.id],
      );
      await logActivity(
        principal.id,
        { action: "user.create", entityType: "user", entityId: id, details: { role: input.role } },
        tx,
      );
    });
  } catch (err) {
    if (isUniqueViolation(err)) return { error: "A login with this email already exists." };
    return failed("add the login", err);
  }
  return { success: true, id };
}

/** Changes a login's role. Moving above "user" removes the user's access grants (admins see everything). */
export async function changeUserRole(userId: string, role: string): Promise<Result> {
  const auth = await authorise(userId);
  if (typeof auth === "string") return { error: auth };
  if (!isRole(role)) return { error: "Choose a role." };

  try {
    const outcome = await dbSystem.tx(async (tx): Promise<Result> => {
      const target = await lockTarget(tx, userId);
      if (!target) return { error: NO_SUCH_USER };
      if (target.role === role) return { success: true };
      if (target.role === "super_admin" && target.status === "active" && !(await anotherSuperAdmin(tx, userId))) {
        return { error: LAST_SUPER_ADMIN };
      }
      await tx.execute("update public.crm_users set role = $2 where id = $1", [userId, role]);
      // Grants are only for users (admin-hierarchy-plan.md §2); an admin needs none.
      const removedGrants = role === "user" ? 0 : await tx.execute("delete from public.user_access_grants where user_id = $1", [userId]);
      await logActivity(
        auth.id,
        {
          action: "user.role_change",
          entityType: "user",
          entityId: userId,
          details: { from: ROLE_LABELS[target.role], to: ROLE_LABELS[role], ...(removedGrants ? { accessRemoved: removedGrants } : {}) },
        },
        tx,
      );
      return { success: true };
    });
    forgetSessionCache(userId);
    return outcome;
  } catch (err) {
    return failed("change the role", err);
  }
}

/**
 * Switches a login off (it can't sign in; open sessions end; its access grants
 * are removed) or back on. Its name stays on everything it did.
 */
export async function setUserActive(userId: string, active: boolean): Promise<Result> {
  const auth = await authorise(userId);
  if (typeof auth === "string") return { error: auth };
  if (typeof active !== "boolean") return { error: INVALID_ID_ERROR };

  try {
    const outcome = await dbSystem.tx(async (tx): Promise<Result> => {
      const target = await lockTarget(tx, userId);
      if (!target) return { error: NO_SUCH_USER };
      if ((target.status === "active") === active) return { success: true };
      if (!active && target.role === "super_admin" && !(await anotherSuperAdmin(tx, userId))) {
        return { error: LAST_SUPER_ADMIN };
      }
      let removedGrants = 0;
      if (active) {
        await tx.execute("update public.crm_users set status = 'active', disabled_at = null where id = $1", [userId]);
      } else {
        await tx.execute("update public.crm_users set status = 'disabled', disabled_at = now() where id = $1", [userId]);
        removedGrants = await tx.execute("delete from public.user_access_grants where user_id = $1", [userId]);
      }
      await logActivity(
        auth.id,
        {
          action: active ? "user.enable" : "user.disable",
          entityType: "user",
          entityId: userId,
          details: removedGrants ? { accessRemoved: removedGrants } : undefined,
        },
        tx,
      );
      return { success: true };
    });
    forgetSessionCache(userId);
    return outcome;
  } catch (err) {
    return failed(active ? "switch the login on" : "switch the login off", err);
  }
}

/**
 * Gives a login a new temporary password. Its open sessions end, and the person
 * must choose their own password after signing in.
 */
export async function resetUserPassword(userId: string, password: string): Promise<Result> {
  const auth = await authorise(userId);
  if (typeof auth === "string") return { error: auth };
  const passwordProblem = newPasswordProblem(password);
  if (passwordProblem) return { error: passwordProblem };

  try {
    const hash = await bcrypt.hash(password, 12);
    const outcome = await dbSystem.tx(async (tx): Promise<Result> => {
      const changed = await tx.execute(
        `update public.crm_users
            set password_hash = $2, password_updated_at = now(), must_change_password = true
          where id = $1`,
        [userId, hash],
      );
      if (!changed) return { error: NO_SUCH_USER };
      await logActivity(
        auth.id,
        { action: "user.password_reset", entityType: "user", entityId: userId, details: { temporary: true } },
        tx,
      );
      return { success: true };
    });
    forgetSessionCache(userId);
    return outcome;
  } catch (err) {
    return failed("reset the password", err);
  }
}

/**
 * Ends every open session of a login (e.g. a lost phone or laptop). The
 * password stays the same; the person signs in again.
 */
export async function signOutEverywhere(userId: string): Promise<Result> {
  const auth = await authorise(userId);
  if (typeof auth === "string") return { error: auth };

  try {
    const outcome = await dbSystem.tx(async (tx): Promise<Result> => {
      // Sessions remember password_updated_at (lib/session.ts); a new value ends them all.
      const changed = await tx.execute(
        "update public.crm_users set password_updated_at = clock_timestamp() where id = $1",
        [userId],
      );
      if (!changed) return { error: NO_SUCH_USER };
      await logActivity(auth.id, { action: "user.sessions_revoked", entityType: "user", entityId: userId }, tx);
      return { success: true };
    });
    forgetSessionCache(userId);
    return outcome;
  } catch (err) {
    return failed("sign the login out", err);
  }
}
