"use server";

// scope: admin-only: erasing needs the contacts.erase capability (super admins, lib/permissions.ts).
import { revalidatePath } from "next/cache";

import { requireActionRole } from "@/lib/auth";
import { eraseContactData, type ErasureCounts } from "@/lib/contact-erasure";
import { dbSystem } from "@/lib/db";
import { minRole } from "@/lib/permissions";
import { confirmPassword } from "@/lib/reauth";
import { hasInvalidId, INVALID_ID_ERROR } from "@/lib/validate";

/**
 * Erases a contact for good (a person asking to be forgotten): super admins
 * only, with the contact's name typed to confirm and the password again.
 * Can't be undone; see lib/contact-erasure.ts for what goes.
 */
export async function eraseContact(
  contactId: string,
  typedName: string,
  password: string,
): Promise<{ counts: ErasureCounts } | { error: string }> {
  const { error: authError, userId } = await requireActionRole(minRole("contacts.erase"));
  if (authError) return { error: "Unauthorized" };
  if (hasInvalidId(contactId)) return { error: INVALID_ID_ERROR };
  if (typeof typedName !== "string" || typeof password !== "string") return { error: "Invalid request." };

  try {
    const contact = await dbSystem.maybeOne<{ name: string | null; phone: string | null }>(
      "select name, phone from public.contacts where id = $1",
      [contactId],
    );
    if (!contact) return { error: "The contact could not be found." };
    // The name, or the phone for a contact without one (the same rule as the dialog).
    const expected = (contact.name?.trim() || contact.phone?.trim() || "").replace(/\s+/g, " ");
    if (!expected || typedName.trim().replace(/\s+/g, " ").toLowerCase() !== expected.toLowerCase()) {
      return { error: "Type the contact's name exactly as shown to confirm." };
    }
    // The password again: an open session alone isn't enough to erase someone.
    const passwordProblem = await confirmPassword(userId, password, "erase");
    if (passwordProblem) return { error: passwordProblem };
  } catch (err) {
    console.error("[erase] check failed:", err instanceof Error ? err.message : err);
    return { error: "Something went wrong. Nothing was changed; try again." };
  }

  let counts: ErasureCounts | null;
  try {
    counts = await eraseContactData(contactId, { actorId: userId, reason: "request" });
  } catch (err) {
    console.error("[erase] failed:", err instanceof Error ? err.message : err);
    return { error: "The contact could not be erased. Nothing was changed." };
  }
  if (!counts) return { error: "The contact could not be found." };

  revalidatePath("/contacts");
  revalidatePath("/investors");
  return { counts };
}
