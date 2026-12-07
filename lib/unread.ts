import { contactScope } from "@/lib/access";
import type { Principal } from "@/lib/auth";
import { dbAs } from "@/lib/db";

/**
 * Unread inbound WhatsApp message counts keyed by contact id, from the
 * unread_conversations(user) SQL function (what this login has not read yet). Returns an empty object on error so a
 * failed lookup never breaks the page that shows the badges. Only contacts the
 * person may see (lib/access.ts).
 */
export async function getUnreadCountsByContact(principal: Principal): Promise<Record<string, number>> {
  let rows: Array<{ contact_id: string; unread_count: number }>;
  try {
    const params: unknown[] = [principal.id];
    rows = await dbAs(principal).query<{ contact_id: string; unread_count: number }>(
      `select u.contact_id, u.unread_count from public.unread_conversations($1::uuid) u
        where ${contactScope(principal, params, "u.contact_id")}`,
      params,
    );
  } catch {
    return {};
  }

  const counts: Record<string, number> = {};
  for (const row of rows) {
    counts[row.contact_id] = Number(row.unread_count);
  }
  return counts;
}
