import { NextResponse } from "next/server";

import { dbAs } from "@/lib/db";
import { messagePreview } from "@/lib/pii";
import { contactScope } from "@/lib/access";
import { getPrincipal } from "@/lib/auth";
import { CONTACT_GROUPS_COLUMN } from "@/lib/contact-queries";

export const dynamic = "force-dynamic";

const COLUMNS =
  "c.id, c.name, c.phone, c.email, c.company, c.tags, c.date_saved, c.notes, " +
  "c.last_message_at, c.last_message_text, c.last_message_direction, c.section_id";

/**
 * Every active contact in one compact response. The Contacts page keeps this
 * in memory so searching, filtering and paging happen instantly in the browser
 * instead of asking the server on every keystroke. A user gets only the
 * contacts they may see (lib/access.ts).
 */
export async function GET() {
  const principal = await getPrincipal();
  if (!principal) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  try {
    // Only the contacts this person may see: this list goes to the browser.
    const params: unknown[] = [];
    const contacts = await dbAs(principal).query<Record<string, unknown>>(
      `select ${COLUMNS}, ${CONTACT_GROUPS_COLUMN} from contacts c
        where c.deleted_at is null and ${contactScope(principal, params)}
        order by c.id asc`,
      params,
    );
    const rows = contacts.map((contact) => ({ ...contact, last_message_text: messagePreview(contact.last_message_text) }));
    return NextResponse.json({ contacts: rows }, { headers: { "Cache-Control": "private, no-store" } });
  } catch {
    return NextResponse.json({ error: "Contacts could not be loaded." }, { status: 500 });
  }
}
