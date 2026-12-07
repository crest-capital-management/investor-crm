"use server";

// scope: admin-only: every action here needs sections.manage or contacts.bulk_edit.
import { revalidatePath } from "next/cache";

import { logActivitySafe } from "@/lib/activity";
import { requireActionRole } from "@/lib/auth";
import { minRole } from "@/lib/permissions";
import { isUniqueViolation, dbAs } from "@/lib/db";
import { isUuid } from "@/lib/validate";

const MAX_NAME_LENGTH = 40;
const MAX_CONTACTS = 5000;

type Result = { success: true } | { error: string };

function refresh() {
  revalidatePath("/contacts");
  revalidatePath("/investors");
}

function cleanName(name: string): string | { error: string } {
  const trimmed = String(name ?? "").replace(/\s+/g, " ").trim();
  if (!trimmed) return { error: "Please enter a name." };
  if (trimmed.length > MAX_NAME_LENGTH) return { error: `Please keep the name under ${MAX_NAME_LENGTH} characters.` };
  return trimmed;
}

function failure(err: unknown, fallback: string): { error: string } {
  if (isUniqueViolation(err)) return { error: "A section with that name already exists." };
  console.error("[sections]", err instanceof Error ? err.message : err);
  return { error: fallback };
}

/** Adds a section at the end of the tab row. */
export async function createSection(name: string): Promise<Result> {
  const { error: authError, principal } = await requireActionRole(minRole("sections.manage"));
  if (authError) return { error: "Unauthorized" };
  const clean = cleanName(name);
  if (typeof clean !== "string") return clean;

  try {
    await dbAs(principal).execute(
      `insert into public.contact_sections (name, sort_order, created_by)
       select $1, coalesce(max(sort_order), 0) + 1, $2 from public.contact_sections`,
      [clean, principal.id],
    );
  } catch (err) {
    return failure(err, "The section could not be added.");
  }
  await logActivitySafe(principal.id, { action: "section.create", entityType: "section", entityId: null, contactId: null, details: { name: clean } });
  refresh();
  return { success: true };
}

export async function renameSection(id: string, name: string): Promise<Result> {
  const { error: authError, principal } = await requireActionRole(minRole("sections.manage"));
  if (authError) return { error: "Unauthorized" };
  if (!isUuid(id)) return { error: "Unknown section." };
  const clean = cleanName(name);
  if (typeof clean !== "string") return clean;

  try {
    const changed = await dbAs(principal).execute("update public.contact_sections set name = $2 where id = $1", [id, clean]);
    if (changed === 0) return { error: "That section no longer exists." };
  } catch (err) {
    return failure(err, "The section could not be renamed.");
  }
  await logActivitySafe(principal.id, { action: "section.rename", entityType: "section", entityId: id, contactId: null, details: { name: clean } });
  refresh();
  return { success: true };
}

/** Deletes a section that has no contacts (deleted contacts are moved to "no section"). */
export async function deleteSection(id: string): Promise<Result> {
  const { error: authError, principal } = await requireActionRole(minRole("sections.manage"));
  if (authError) return { error: "Unauthorized" };
  if (!isUuid(id)) return { error: "Unknown section." };

  try {
    const result = await dbAs(principal).tx(async (tx) => {
      const { count } = await tx.one<{ count: number }>(
        "select count(*)::int as count from public.contacts where section_id = $1 and deleted_at is null",
        [id],
      );
      if (count > 0) {
        return { error: `This section still has ${count} contact${count === 1 ? "" : "s"}. Move them to another section first.` };
      }
      // Contacts deleted earlier may still point at it.
      await tx.execute("update public.contacts set section_id = null where section_id = $1", [id]);
      const deleted = await tx.execute("delete from public.contact_sections where id = $1", [id]);
      return deleted === 0 ? { error: "That section no longer exists." } : null;
    });
    if (result) return result;
  } catch (err) {
    return failure(err, "The section could not be deleted.");
  }
  await logActivitySafe(principal.id, { action: "section.delete", entityType: "section", entityId: id, contactId: null });
  refresh();
  return { success: true };
}

/** Puts contacts into a section (sectionId null = no section). */
export async function moveContactsToSection(
  contactIds: string[],
  sectionId: string | null,
): Promise<{ success: true; updated: number } | { error: string }> {
  const { error: authError, userId, principal } = await requireActionRole(minRole("contacts.bulk_edit"));
  if (authError) return { error: "Unauthorized" };
  if (sectionId !== null && !isUuid(sectionId)) return { error: "Unknown section." };

  const ids = [...new Set(contactIds.map((id) => String(id).trim()).filter((id) => isUuid(id)))];
  if (ids.length === 0) return { error: "No contacts were selected." };
  if (ids.length > MAX_CONTACTS) return { error: `Please select at most ${MAX_CONTACTS} contacts at a time.` };

  let updated: number;
  try {
    if (sectionId) {
      const exists = await dbAs(principal).maybeOne("select 1 from public.contact_sections where id = $1", [sectionId]);
      if (!exists) return { error: "That section no longer exists." };
    }
    updated = await dbAs(principal).execute(
      "update public.contacts set section_id = $2 where id = any($1::uuid[]) and deleted_at is null",
      [ids, sectionId],
    );
  } catch (err) {
    return failure(err, "The contacts could not be moved.");
  }
  await logActivitySafe(userId, {
    action: "contact.section_move",
    entityType: "contact",
    details: { sectionId, selected: ids.length, updated },
  });
  refresh();
  return { success: true, updated };
}
