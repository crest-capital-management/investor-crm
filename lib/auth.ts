import { getToken } from "next-auth/jwt";
import { cookies } from "next/headers";
import { notFound, redirect } from "next/navigation";
import { db } from "@/lib/db";
import { hasRole, type Role } from "@/lib/roles";
import { currentSessionRole } from "@/lib/session";

/**
 * Every auth check for pages, server actions and API routes lives here.
 *
 * Anyone with an active account in public.crm_users can sign in (password +
 * emailed code). What they may do depends on their role (lib/roles.ts,
 * admin-hierarchy-plan.md §2), which is read from the database on every
 * request (lib/session.ts), never trusted from the cookie.
 *
 * Pages and actions that need a minimum role use requireRole /
 * requireActionRole; a page below the role answers 404 (so hidden pages
 * aren't revealed), an action answers "Unauthorized".
 */

/** The signed-in person, as every check sees them. */
export type Principal = { id: string; role: Role };

export type CrmUser = {
  id: string;
  email: string;
  name: string | null;
  role: Role;
  created_at: string;
  last_login_at: string | null;
  /** Signed in with a temporary password (Users page): must choose their own. */
  must_change_password: boolean;
};

/**
 * The signed-in person, or null. The session is a signed cookie, checked on
 * this server, and must still be current: the account exists, is active and
 * its password hasn't changed since this session signed in (lib/session.ts;
 * one cached database lookup, cheap enough for API routes polled every few
 * seconds).
 */
export async function getPrincipal(): Promise<Principal | null> {
  const token = await getToken({
    req: { cookies: await cookies(), headers: {} } as unknown as Parameters<typeof getToken>[0]["req"],
    secret: process.env.NEXTAUTH_SECRET,
  });
  if (!token?.sub) return null;
  const role = await currentSessionRole(token.sub, token.pv, token.amr);
  return role ? { id: token.sub, role } : null;
}

/** The signed-in user's id, or null (API routes that only need a session). */
export async function getOwnerSessionId(): Promise<string | null> {
  return (await getPrincipal())?.id ?? null;
}

/**
 * For pages (Server Components): the signed-in person and their account, or a
 * redirect to /login.
 */
export async function requireAuth() {
  const principal = await getPrincipal();
  const user = principal
    ? await db.maybeOne<CrmUser>(
        "select id, email, name, role, created_at, last_login_at, must_change_password from public.crm_users where id = $1",
        [principal.id],
      )
    : null;
  if (!principal || !user) redirect("/login");

  return { db, user, principal };
}

/** Faster version of requireAuth for pages that only need the database and the person. */
export async function requireAuthFast() {
  const principal = await getPrincipal();
  if (!principal) redirect("/login");

  return { db, principal };
}

/** For pages that need a minimum role: signed out -> /login, role too low -> 404. */
export async function requireRole(min: Role) {
  const result = await requireAuthFast();
  if (!hasRole(result.principal.role, min)) notFound();
  return result;
}

/**
 * For Server Actions: the signed-in person, or an "Unauthorized" error to
 * return instead of redirecting.
 */
export async function requireActionAuth() {
  const principal = await getPrincipal();
  if (!principal) return { db: null, userId: null, principal: null, error: "Unauthorized" as const };

  return { db, userId: principal.id, principal, error: null };
}

/** For Server Actions that need a minimum role: same as requireActionAuth, plus the role check. */
export async function requireActionRole(min: Role) {
  const result = await requireActionAuth();
  if (result.error) return result;
  if (!hasRole(result.principal.role, min)) {
    return { db: null, userId: null, principal: null, error: "Unauthorized" as const };
  }
  return result;
}

/** For API routes that need a minimum role: the person, or null (answer 401/404). */
export async function getPrincipalWithRole(min: Role): Promise<Principal | null> {
  const principal = await getPrincipal();
  return principal && hasRole(principal.role, min) ? principal : null;
}
