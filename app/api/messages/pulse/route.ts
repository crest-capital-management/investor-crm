import { NextResponse } from "next/server";
import { contactScope } from "@/lib/access";
import { getPrincipal } from "@/lib/auth";
import { dbAs } from "@/lib/db";
import { takeLimit, tooManyRequests } from "@/lib/rate-limit";

export const dynamic = "force-dynamic";

/**
 * A tiny fingerprint of the WhatsApp message table (how many messages, the newest
 * one, and how many have been delivered or read). The browser polls this every few
 * seconds and only reloads the chat lists when the fingerprint changes.
 * Keep the count and newest time first: components/realtime-bridge.tsx reads
 * those two parts to tell new messages apart from delivery-status changes.
 */
export async function GET() {
  // The signed session cookie plus the cached session check (lib/session.ts), since this runs every few seconds per open tab.
  const principal = await getPrincipal();
  if (!principal) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const limited = await takeLimit("pulse", principal.id);
  if (limited) return tooManyRequests(limited);

  try {
    // Over the person's own contacts only, so a user can't tell when hidden chats change.
    const params: unknown[] = [];
    const scope = contactScope(principal, params, "contact_id");
    const row = await dbAs(principal).one<{ fingerprint: string }>(
      `select concat_ws(
                '|',
                count(*),
                coalesce(max(created_at)::text, ''),
                count(*) filter (where status in ('delivered', 'read')),
                count(*) filter (where status = 'read'),
                count(*) filter (where status = 'failed')
              ) as fingerprint
         from public.whatsapp_messages
        where deleted_at is null and ${scope}`,
      params,
    );
    return NextResponse.json({ fingerprint: row.fingerprint }, { headers: { "Cache-Control": "no-store" } });
  } catch {
    return NextResponse.json({ error: "Could not check for new messages." }, { status: 500 });
  }
}
