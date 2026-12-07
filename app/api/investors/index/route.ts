import { NextResponse } from "next/server";

import { dbAs } from "@/lib/db";
import { messagePreview, tagMatch } from "@/lib/pii";
import { contactScope } from "@/lib/access";
import { getPrincipal } from "@/lib/auth";
import { INVESTOR_TAGS } from "@/lib/tags";

export const dynamic = "force-dynamic";

const COLUMNS =
  "id, name, phone, email, company, tags, date_saved, notes, last_message_at, last_message_text, last_message_direction, section_id";

type Row = Record<string, unknown>;

/**
 * Every investor with their last interaction and next follow-up, in one
 * response, so the Investors page can search and page instantly in the browser.
 * A user gets only the investors they may see (lib/access.ts).
 */
export async function GET() {
  const principal = await getPrincipal();
  if (!principal) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  try {
    const params: unknown[] = [];
    const investors = await dbAs(principal).query<Row>(
      `select ${COLUMNS} from contacts
        where ${tagMatch("", params, INVESTOR_TAGS)} and deleted_at is null and ${contactScope(principal, params, "id")}
        order by id asc`,
      params,
    );

    // The latest interaction and the earliest pending follow-up per contact.
    const [interactions, followUps] = await Promise.all([
      dbAs(principal).query<{ contact_id: string; created_at: string }>(
        `select contact_id, max(created_at) as created_at
           from interactions where deleted_at is null and contact_id is not null
          group by contact_id`,
      ),
      dbAs(principal).query<{ contact_id: string; due_date: string }>(
        `select contact_id, min(due_date) as due_date
           from follow_ups where is_done = false and deleted_at is null and contact_id is not null
          group by contact_id`,
      ),
    ]);

    const lastInteraction = new Map<string, string>();
    for (const interaction of interactions) {
      lastInteraction.set(interaction.contact_id, interaction.created_at);
    }
    const nextFollowUp = new Map<string, string>();
    for (const followUp of followUps) {
      nextFollowUp.set(followUp.contact_id, followUp.due_date);
    }

    const rows = investors.map((investor) => ({
      ...investor,
      last_message_text: messagePreview(investor.last_message_text),
      contact_groups: null,
      lastInteraction: lastInteraction.get(String(investor.id)) ?? null,
      nextFollowUp: nextFollowUp.get(String(investor.id)) ?? null,
    }));
    return NextResponse.json({ investors: rows }, { headers: { "Cache-Control": "private, no-store" } });
  } catch {
    return NextResponse.json({ error: "Investors could not be loaded." }, { status: 500 });
  }
}
