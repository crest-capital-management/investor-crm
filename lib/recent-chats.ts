import { contactScope } from "@/lib/access";
import type { Principal } from "@/lib/auth";
import { dbAs } from "@/lib/db";

/**
 * Recent chats (admin hierarchy step 5b; admin-hierarchy-plan.md §6.4):
 * one row per WhatsApp chat, newest message first, whichever way it went, so a
 * reply right after a broadcast moves its chat to the top instead of being
 * buried. For each chat we also work out who last wrote to the client and
 * whether the client has answered since.
 *
 * Only contacts the person may see (contactScope): users see their own
 * contacts' chats, admins and super admins see all.
 */

export const CHAT_TABS = [
  { key: "today", label: "Today" },
  { key: "24h", label: "Last 24 hours" },
  { key: "7d", label: "Last 7 days" },
  { key: "not_replied", label: "Not replied" },
] as const;

export type ChatTab = (typeof CHAT_TABS)[number]["key"];

export function parseTab(value: string | undefined): ChatTab {
  return CHAT_TABS.find((t) => t.key === value)?.key ?? "today";
}

export type RecentChat = {
  contact_id: string;
  name: string | null;
  phone: string | null;
  last_at: string;
  last_direction: "in" | "out";
  last_text: string | null;
  last_has_media: boolean;
  /** Our latest outgoing message to this contact (any age). */
  out_at: string | null;
  out_status: string | null;
  out_origin: string | null;
  out_sender_id: string | null;
  out_sender_name: string | null;
  /** The client wrote back after our latest outgoing message. */
  replied: boolean;
};

/** The start of the period, as SQL (India time for "today"). */
function sinceSql(tab: ChatTab): string {
  switch (tab) {
    case "today":
      return "(date_trunc('day', now() at time zone 'Asia/Kolkata') at time zone 'Asia/Kolkata')";
    case "24h":
      return "(now() - interval '24 hours')";
    default:
      return "(now() - interval '7 days')";
  }
}

export async function getRecentChats(
  principal: Principal,
  opts: { tab: ChatTab; sender?: string; page: number; pageSize: number },
): Promise<{ rows: RecentChat[]; total: number; page: number }> {
  const params: unknown[] = [];
  const scope = contactScope(principal, params, "m.contact_id");
  const since = sinceSql(opts.tab);

  const filters: string[] = [];
  if (opts.tab === "not_replied") {
    // Our message went out in the period and the client has not answered since.
    filters.push(`c.out_at >= ${since} and not c.replied`);
  }
  if (opts.sender) {
    params.push(opts.sender);
    filters.push(`c.out_sender_id = $${params.length}::uuid`);
  }
  const where = filters.length ? `where ${filters.join(" and ")}` : "";

  const base = `
    with last_any as (
      select distinct on (m.contact_id) m.contact_id, m.sent_at, m.direction, m.message_text, m.media_url
        from public.whatsapp_messages m
        join public.contacts k on k.id = m.contact_id and k.deleted_at is null
       where m.deleted_at is null and m.sent_at >= ${since} and ${scope}
       order by m.contact_id, m.sent_at desc, m.created_at desc
    ),
    chats as (
      select la.contact_id, la.sent_at as last_at, la.direction as last_direction, la.message_text as last_text,
             (la.media_url is not null) as last_has_media,
             lo.sent_at as out_at, lo.status as out_status, lo.origin as out_origin,
             coalesce(lo.sent_by, bs.sent_by) as out_sender_id,
             (select coalesce(nullif(u.name, ''), u.email) from public.crm_users u
               where u.id = coalesce(lo.sent_by, bs.sent_by)) as out_sender_name,
             coalesce(lo.replied, false) as replied
        from last_any la
        left join lateral (
          -- Our latest message by a person or a broadcast. An auto-reply is not a message
          -- "we" wrote: the client's own message came before it.
          select m.sent_at, m.status, m.origin, m.sent_by, m.wamid,
                 exists (select 1 from public.whatsapp_messages i
                          where i.contact_id = m.contact_id and i.direction = 'in' and i.deleted_at is null
                            and i.sent_at > m.sent_at) as replied
            from public.whatsapp_messages m
           where m.contact_id = la.contact_id and m.direction = 'out' and m.deleted_at is null
             and coalesce(m.origin, '') <> 'auto_reply'
           order by m.sent_at desc limit 1
        ) lo on true
        -- A broadcast's messages carry no sender; it is the one on the broadcast (matched by message id).
        -- Joined once for all chats, not inside the lookup above.
        left join (
          -- One row per message id (the column is not unique), so the join can never multiply chats.
          select distinct on (br.wamid) br.wamid, bc.sent_by
            from public.broadcast_recipients br
            join public.broadcasts bc on bc.id = br.broadcast_id
           where br.wamid is not null and bc.sent_by is not null
           order by br.wamid, bc.id
        ) bs on lo.sent_by is null and lo.origin = 'broadcast' and bs.wamid = lo.wamid
    )`;

  const size = Math.floor(opts.pageSize);
  type Row = Omit<RecentChat, "name" | "phone"> & { total_rows: number };
  const fetchPage = (number: number) =>
    dbAs(principal).query<Row>(
      `${base}
       select c.contact_id, c.last_at, c.last_direction, c.last_text, c.last_has_media, c.out_at, c.out_status,
              c.out_origin, c.out_sender_id, c.out_sender_name, c.replied, count(*) over ()::int as total_rows
         from chats c ${where}
        order by c.last_at desc, c.contact_id
        limit ${size} offset ${(number - 1) * size}`,
      params,
    );
  let page = Math.max(1, Math.floor(opts.page));
  let found = await fetchPage(page);
  let total = found[0]?.total_rows ?? 0;
  if (found.length === 0 && page > 1) {
    // A page past the end shows the last page (one more query, only then).
    total = (await dbAs(principal).one<{ n: number }>(`${base} select count(*)::int as n from chats c ${where}`, params)).n;
    page = Math.max(1, Math.ceil(total / size));
    found = total > 0 ? await fetchPage(page) : [];
  }
  const rows = found.map(({ total_rows, ...rest }) => {
    void total_rows;
    return rest;
  });
  if (rows.length === 0) return { rows: [], total, page };

  // Names and numbers (encrypted columns, decrypted on read) for the rows shown only.
  const people = await dbAs(principal).query<{ id: string; name: string | null; phone: string | null }>(
    "select id, name, phone from public.contacts where id = any($1::uuid[])",
    [rows.map((r) => r.contact_id)],
  );
  const byId = new Map(people.map((p) => [p.id, p]));
  return {
    rows: rows.map((r) => ({
      ...r,
      name: byId.get(r.contact_id)?.name ?? null,
      phone: byId.get(r.contact_id)?.phone ?? null,
    })),
    total,
    page,
  };
}
