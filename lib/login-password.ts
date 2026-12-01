import bcrypt from "bcryptjs";
import { logActivitySafe, type RequestInfo } from "@/lib/activity";
import { db } from "@/lib/db";
import { clearLoginFailures, isLoginBlocked, recordLoginFailure } from "@/lib/login-rate-limit";

// Hash of a random throwaway string. Compared against when the email is unknown,
// so a wrong email takes as long as a wrong password.
const DUMMY_HASH = "$2b$12$yGBBTVx.IHyVQaxEwVLgq.w/cYV7N54L1CeQo9y0cW.OXBCH2YAtK";

/** Shown to a disabled login after a right password (never for a wrong one). */
export const DISABLED_MESSAGE = "This login has been switched off. Please ask your CRM administrator.";

export type LoginUser = { id: string; email: string; name: string | null; password_updated_at: string; status: string };

/**
 * Step 1 of signing in: checks email + password, with the lockout (5 wrong in
 * 15 minutes per address). Returns the account, or an error to show. The same
 * message for an unknown email and a wrong password.
 *
 * clearOnSuccess: forget earlier failures when the password is right. Only for
 * a complete sign-in (the password-only emergency mode). With the code step on,
 * the failures are cleared after the right code instead (lib/auth-options.ts),
 * so a right password cannot wipe out wrong-code attempts.
 */
export async function checkLoginPassword(
  emailInput: string,
  password: string,
  request: RequestInfo,
  { clearOnSuccess }: { clearOnSuccess: boolean },
): Promise<{ user: LoginUser } | { error: string }> {
  const ip = request.ip;
  const email = emailInput.trim().toLowerCase();
  if (!email || !password) return { error: "Invalid email or password." };
  if (isLoginBlocked(email, ip)) {
    await logActivitySafe(null, {
      action: "auth.login_failed",
      outcome: "denied",
      entityType: "user",
      details: { reason: "locked", email },
      request,
    });
    return { error: "Too many attempts. Please wait 15 minutes and try again." };
  }

  const user = await db.maybeOne<LoginUser & { password_hash: string }>(
    "select id, email, name, password_hash, password_updated_at, status from public.crm_users where email = $1",
    [email],
  );
  const ok = await bcrypt.compare(password, user?.password_hash ?? DUMMY_HASH);
  if (!user || !ok) {
    recordLoginFailure(email, ip);
    await logActivitySafe(null, {
      action: "auth.login_failed",
      outcome: "failed",
      entityType: "user",
      entityId: user?.id ?? null,
      details: { reason: user ? "wrong_password" : "unknown_email", email },
      request,
    });
    return { error: "Invalid email or password." };
  }
  // A disabled login (admin hierarchy) can't sign in, even with the right password.
  if (user.status !== "active") {
    await logActivitySafe(null, {
      action: "auth.login_blocked",
      outcome: "denied",
      entityType: "user",
      entityId: user.id,
      request,
    });
    return { error: DISABLED_MESSAGE };
  }
  if (clearOnSuccess) clearLoginFailures(email, ip);
  return {
    user: {
      id: user.id,
      email: user.email,
      name: user.name,
      password_updated_at: user.password_updated_at,
      status: user.status,
    },
  };
}
