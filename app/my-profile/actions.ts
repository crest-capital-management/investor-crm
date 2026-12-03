"use server";

import bcrypt from "bcryptjs";
import { logActivity } from "@/lib/activity";
import { getPrincipal, requireActionAuth } from "@/lib/auth";
import { db } from "@/lib/db";
import { newPasswordProblem } from "@/lib/password-rules";
import { confirmPassword } from "@/lib/reauth";
import type { Role } from "@/lib/roles";
import { forgetSessionCache } from "@/lib/session";

/**
 * The signed-in person's role, for showing or hiding menu links (the sidebar).
 * Only cosmetic: every page and action checks the role again on the server.
 */
export async function getMyRole(): Promise<Role | null> {
  return (await getPrincipal())?.role ?? null;
}

/**
 * Changes the signed-in user's own password (My Profile). Needs the current
 * password (wrong ones count towards the login lockout). Every session of the
 * account ends, this one included (lib/session.ts), so the user signs in again
 * with the new password.
 */
export async function changeOwnPassword(
  currentPassword: string,
  newPassword: string,
  repeatPassword: string,
): Promise<{ success?: true; error?: string }> {
  const { error: authError, userId } = await requireActionAuth();
  if (authError) return { error: "Unauthorized" };

  const problem = newPasswordProblem(newPassword);
  if (problem) return { error: problem.replace("The password", "The new password") };
  if (newPassword !== repeatPassword) return { error: "The two new passwords are not the same." };
  if (newPassword === currentPassword) return { error: "The new password must be different from the current one." };

  const wrong = await confirmPassword(userId, currentPassword, "password_change");
  if (wrong) return { error: wrong === "That password is not right." ? "Your current password is not right." : wrong };

  try {
    const hash = await bcrypt.hash(newPassword, 12);
    // The log entry is part of the change: no password change without its record.
    await db.tx(async (tx) => {
      // A temporary password (set on the Users page) is replaced now, so the forced change is done.
      await tx.execute(
        `update public.crm_users
            set password_hash = $2, password_updated_at = now(), must_change_password = false
          where id = $1`,
        [userId, hash],
      );
      await logActivity(userId, { action: "auth.password_changed", entityType: "user", entityId: userId }, tx);
    });
  } catch (err) {
    console.error("[password] could not change the password:", err instanceof Error ? err.message : err);
    return { error: "The password could not be changed. Please try again." };
  }
  // End this account's sessions on this server at once (not after the cache time).
  forgetSessionCache(userId);
  return { success: true };
}
