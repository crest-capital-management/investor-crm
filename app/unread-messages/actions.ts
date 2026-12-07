"use server";

import { revalidatePath } from "next/cache";
import { canSeeContact, CONTACT_NOT_FOUND, contactScope } from "@/lib/access";
import { requireActionAuth } from "@/lib/auth";
import { can } from "@/lib/permissions";
import { dbAs } from "@/lib/db";
import { isUuid } from "@/lib/sql";
import { getUnknownConversations } from "@/lib/unknown-numbers";

export async function getUnreadConversationCount(): Promise<number> {
  const { error: authError, principal } = await requireActionAuth();
  if (authError) return 0;

  // Unread is per person: conversations this login has not read (migration 009).
  const params: unknown[] = [principal.id];
  const scope = contactScope(principal, params, "u.contact_id");
  const [count, unknown] = await Promise.all([
    dbAs(principal)
      .one<{ n: number }>(`select count(*)::int as n from public.unread_conversations($1::uuid) u where ${scope}`, params)
      .then((row) => row.n)
      .catch(() => 0),
    can(principal.role, "unknown_numbers.view") ? getUnknownConversations() : Promise.resolve([]),
  ]);

  // Numbers that messaged but aren't saved as contacts count too.
  return count + unknown.length;
}

export async function markConversationRead(contactId: string) {
  const { error: authError, principal } = await requireActionAuth();
  if (authError) return { error: "Unauthorized" };

  const normalizedContactId = contactId.trim();
  if (!normalizedContactId || !isUuid(normalizedContactId)) return { error: CONTACT_NOT_FOUND };
  if (!(await canSeeContact(principal, normalizedContactId).catch(() => false))) return { error: CONTACT_NOT_FOUND };

  try {
    await dbAs(principal).execute(
      `insert into public.contact_reads (user_id, contact_id, read_at) values ($1::uuid, $2::uuid, now())
       on conflict (user_id, contact_id) do update set read_at = excluded.read_at`,
      [principal.id, normalizedContactId],
    );
  } catch {
    return { error: "The conversation could not be marked as read." };
  }

  revalidatePath("/unread-messages");
  return { success: true as const };
}

export async function markAllConversationsRead() {
  const { error: authError, principal } = await requireActionAuth();
  if (authError) return { error: "Unauthorized" };

  let contactIds: string[];
  try {
    const params: unknown[] = [principal.id];
    const data = await dbAs(principal).query<{ contact_id: string }>(
      `select u.contact_id from public.unread_conversations($1::uuid) u where ${contactScope(principal, params, "u.contact_id")}`,
      params,
    );
    contactIds = data.map((row) => row.contact_id);
  } catch {
    return { error: "Unread conversations could not be loaded." };
  }
  if (contactIds.length === 0) return { success: true as const, marked: 0 };

  try {
    await dbAs(principal).execute(
      `insert into public.contact_reads (user_id, contact_id, read_at)
       select $1::uuid, c, now() from unnest($2::uuid[]) as c
       on conflict (user_id, contact_id) do update set read_at = excluded.read_at`,
      [principal.id, contactIds],
    );
  } catch {
    return { error: "Conversations could not be marked as read." };
  }

  revalidatePath("/unread-messages");
  return { success: true as const, marked: contactIds.length };
}
