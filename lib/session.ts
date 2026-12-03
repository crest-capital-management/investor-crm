import { db } from "@/lib/db";
import { EMAIL_CODE_AMR, emailCodeLoginDisabled } from "@/lib/login-mode";
import { isRole, type Role } from "@/lib/roles";

/**
 * Is a signed session still valid, and with which role? (TSK-38 package 7a;
 * roles: admin-hierarchy-plan.md step 1.)
 *
 * The session cookie is signed and lasts 7 days, so on its own it would stay
 * valid after the account's password is changed or the account is removed. At
 * sign-in the session records the account's password_updated_at
 * (lib/auth-options.ts, as `pv`); a session is current only while the account
 * still exists, is active (not disabled) and that value is unchanged.
 * azure/set-password.mjs sets password_updated_at, so changing a password ends
 * every open session of that account. The stored value is compared as it is
 * (not against a clock), so clock differences between servers don't matter.
 *
 * The role always comes from the database (this lookup), never from the
 * cookie, so a role change or a disabled account takes effect within the
 * cache time below, without signing in again.
 *
 * Used by proxy.ts (pages and API routes) and lib/auth.ts (pages, actions,
 * API routes), so both layers agree.
 */

// Lookups are cached briefly: the chat polls every few seconds. A change made
// from another process (a script) takes effect within this time.
const CACHE_MS = 10_000;
// At most this many accounts are cached; beyond that the oldest entry goes.
const CACHE_MAX_ENTRIES = 1000;

type AccountState = { passwordUpdatedAt: string; role: Role; active: boolean; mustChangePassword: boolean } | null;
const cache = new Map<string, { at: number; account: AccountState }>();

/** The account's password version, role and status, or null if there is no such account. */
async function accountState(userId: string): Promise<AccountState> {
  const hit = cache.get(userId);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.account;
  const row = await db.maybeOne<{ password_updated_at: string; role: string; status: string; must_change_password: boolean }>(
    "select password_updated_at, role, status, must_change_password from public.crm_users where id = $1",
    [userId],
  );
  // An unknown role (should not happen: a check constraint) counts as no account.
  const account: AccountState =
    row && isRole(row.role)
      ? {
          passwordUpdatedAt: row.password_updated_at,
          role: row.role,
          active: row.status === "active",
          mustChangePassword: row.must_change_password === true,
        }
      : null;
  // Re-inserting moves the account to the end, so the first key is always the
  // least recently looked up. Only that one is dropped when the cache is full
  // (not the whole cache, which would send every session to the database at once).
  cache.delete(userId);
  cache.set(userId, { at: Date.now(), account });
  if (cache.size > CACHE_MAX_ENTRIES) {
    const oldest = cache.keys().next().value;
    if (oldest !== undefined) cache.delete(oldest);
  }
  return account;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type CurrentSession = {
  role: Role;
  /** Signed in with a temporary password (Users page): must choose their own first. */
  mustChangePassword: boolean;
};

/**
 * The role of a current session, or null when the session is not current: the
 * user no longer exists or is disabled, their password changed since this
 * session signed in, or it signed in without an emailed code (package 7b;
 * password-only sessions count only while EMAIL_CODE_LOGIN_DISABLED=1).
 */
export async function currentSession(userId: unknown, passwordVersion: unknown, amr: unknown): Promise<CurrentSession | null> {
  if (typeof userId !== "string" || !UUID.test(userId)) return null;
  if (typeof passwordVersion !== "string" || !passwordVersion) return null;
  if (amr !== EMAIL_CODE_AMR && !emailCodeLoginDisabled()) return null;
  try {
    const account = await accountState(userId);
    if (!account || !account.active || account.passwordUpdatedAt !== passwordVersion) return null;
    return { role: account.role, mustChangePassword: account.mustChangePassword };
  } catch (err) {
    // A database problem must not let a session through unchecked.
    console.error("[session] could not check the session:", err instanceof Error ? err.message : err);
    return null;
  }
}

/** The role of a current session, or null (see currentSession). */
export async function currentSessionRole(userId: unknown, passwordVersion: unknown, amr: unknown): Promise<Role | null> {
  return (await currentSession(userId, passwordVersion, amr))?.role ?? null;
}

/** True if the session is current (see currentSessionRole). */
export async function isSessionCurrent(userId: unknown, passwordVersion: unknown, amr: unknown): Promise<boolean> {
  return (await currentSessionRole(userId, passwordVersion, amr)) !== null;
}

/** The account's role now (cached like the session check), or null. For the activity log. */
export async function currentRole(userId: string): Promise<Role | null> {
  if (!UUID.test(userId)) return null;
  try {
    return (await accountState(userId))?.role ?? null;
  } catch {
    return null;
  }
}

/** Forgets the cached lookup for an account, after this server changed its password, role or status. */
export function forgetSessionCache(userId: string): void {
  cache.delete(userId);
}
