import { dbSystem } from "@/lib/db";
import { filterVisibleContactIds } from "@/lib/access";
import type { Principal } from "@/lib/auth";
import { isUuid } from "@/lib/sql";

/**
 * Team activity (admin hierarchy step 5; admin-hierarchy-plan.md §6.3).
 *
 * Who sees whose work:
 * - super admin: everyone;
 * - admin: users and other admins, not super admins;
 * - user: only themselves ("My activity").
 * Every query here is limited to `teamMembers(principal)`.
 *
 * Counts come from the attributed tables (whatsapp_messages.sent_by,
 * interactions.created_by, follow_ups.created_by) and the activity log.
 * All dates are India time.
 */

export type TeamMember = {
  id: string;
  name: string | null;
  email: string;
  role: string;
  status: "active" | "disabled";
};

const ROLE_ORDER = "case role when 'super_admin' then 0 when 'admin' then 1 else 2 end";

/** The people this person may see the activity of. */
export async function teamMembers(principal: Principal): Promise<TeamMember[]> {
  const params: unknown[] = [];
  let where = "true";
  if (principal.role === "admin") where = "role in ('admin', 'user')";
  else if (principal.role === "user") {
    params.push(principal.id);
    where = "id = $1";
  }
  return dbSystem.query<TeamMember>(
    `select id, name, email, role, status from public.crm_users where ${where} order by status, ${ROLE_ORDER}, email`,
    params,
  );
}

// ---------------------------------------------------------------- date range

export type DateRange = { preset: "today" | "7d" | "30d" | "custom"; from: string; to: string };

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const MAX_RANGE_DAYS = 366;

function istDate(offsetDays = 0): string {
  const d = new Date(Date.now() + offsetDays * 86_400_000);
  return d.toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });
}

function validDate(value: string | undefined): value is string {
  if (!value || !DATE.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00Z`);
  // Round trip, so 2026-02-31 (which Date rolls over to 3 March) is refused.
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

/** Today, the last 7 days (default), the last 30 days, or a custom from/to (at most a year). */
export function parseRange(query: { range?: string; from?: string; to?: string }): DateRange {
  const today = istDate();
  if (query.range === "today") return { preset: "today", from: today, to: today };
  if (query.range === "30d") return { preset: "30d", from: istDate(-29), to: today };
  if (query.range === "custom" && validDate(query.from) && validDate(query.to)) {
    let from = query.from;
    let to = query.to;
    if (from > to) [from, to] = [to, from];
    const days = (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000;
    if (days > MAX_RANGE_DAYS) from = new Date(Date.parse(`${to}T00:00:00Z`) - MAX_RANGE_DAYS * 86_400_000).toISOString().slice(0, 10);
    return { preset: "custom", from, to };
  }
  return { preset: "7d", from: istDate(-6), to: today };
}

/** SQL for "created in the range" on a timestamp column (the range is whole India days). */
function inRange(column: string, fromParam: string, toParam: string): string {
  return `${column} >= (${fromParam}::date::timestamp at time zone 'Asia/Kolkata')
          and ${column} < ((${toParam}::date + 1)::timestamp at time zone 'Asia/Kolkata')`;
}

// -------------------------------------------------------------------- stats

/**
 * Who sent an outgoing WhatsApp message (alias `m`). One-to-one chats carry
 * sent_by; a broadcast's messages are saved without one (origin 'broadcast'),
 * so their sender is the one on the broadcast, matched through the message id.
 * Use BROADCAST_SENDER_JOIN in the FROM clause together with MESSAGE_SENDER.
 */
export const MESSAGE_SENDER = "coalesce(m.sent_by, bs.sent_by)";
export const BROADCAST_SENDER_JOIN = `left join (
    select br.wamid, bc.sent_by
      from public.broadcast_recipients br
      join public.broadcasts bc on bc.id = br.broadcast_id
     where br.wamid is not null and bc.sent_by is not null
  ) bs on m.sent_by is null and m.origin = 'broadcast' and bs.wamid = m.wamid`;

export type MemberStats = TeamMember & {
  last_active_at: string | null;
  sent: number;
  delivered_or_read: number;
  read: number;
  replies: number;
  notes: number;
  followups_done: number;
  followups_overdue: number;
  contacts_added: number;
  contacts_edited: number;
  contacts_viewed: number;
  active_in_range: boolean;
};

/** One row of numbers per person for the range. `ids` must come from teamMembers(). */
export async function getMemberStats(ids: string[], range: DateRange): Promise<MemberStats[]> {
  if (ids.length === 0) return [];
  const logRange = inRange("l.occurred_at", "$2", "$3");
  return dbSystem.query<MemberStats>(
    `with sent as (
       select m.contact_id, m.created_at, m.status, ${MESSAGE_SENDER} as sender
         from public.whatsapp_messages m
         ${BROADCAST_SENDER_JOIN}
        where m.direction = 'out' and m.deleted_at is null and ${inRange("m.created_at", "$2", "$3")}
          and ${MESSAGE_SENDER} = any($1::uuid[])
     )
     select u.id, u.name, u.email, u.role, u.status,
            (select max(l.occurred_at) from public.activity_log l where l.actor_id = u.id) as last_active_at,
            (select count(*)::int from sent s where s.sender = u.id) as sent,
            (select count(*)::int from sent s where s.sender = u.id and s.status in ('delivered', 'read')) as delivered_or_read,
            (select count(*)::int from sent s where s.sender = u.id and s.status = 'read') as read,
            -- contacts that wrote back after a message this person sent in the range
            (select count(distinct s.contact_id)::int from sent s
              where s.sender = u.id
                and exists (select 1 from public.whatsapp_messages i
                             where i.contact_id = s.contact_id and i.direction = 'in'
                               and i.deleted_at is null and i.created_at > s.created_at)) as replies,
            (select count(*)::int from public.interactions n
              where n.created_by = u.id and n.type = 'meeting' and n.deleted_at is null
                and ${inRange("n.created_at", "$2", "$3")}) as notes,
            (select count(*)::int from public.activity_log l
              where l.actor_id = u.id and l.action = 'follow_up.complete' and l.outcome = 'success' and ${logRange}) as followups_done,
            (select count(*)::int from public.follow_ups f
              where coalesce(f.assigned_to, f.created_by) = u.id and f.deleted_at is null and not coalesce(f.is_done, false)
                and f.due_date < (now() at time zone 'Asia/Kolkata')::date) as followups_overdue,
            (select count(*)::int from public.activity_log l
              where l.actor_id = u.id and l.action = 'contact.create' and l.outcome = 'success' and ${logRange}) as contacts_added,
            (select count(*)::int from public.activity_log l
              where l.actor_id = u.id and l.action = 'contact.update' and l.outcome = 'success' and ${logRange}) as contacts_edited,
            (select count(distinct l.contact_id)::int from public.activity_log l
              where l.actor_id = u.id and l.action = 'contact.view' and ${logRange}) as contacts_viewed,
            exists (select 1 from public.activity_log l where l.actor_id = u.id and l.outcome = 'success' and ${logRange}) as active_in_range
       from public.crm_users u
      where u.id = any($1::uuid[])
      order by u.status, case u.role when 'super_admin' then 0 when 'admin' then 1 else 2 end, u.email`,
    [ids, range.from, range.to],
  );
}

export type DailyMessages = { day: string; user_id: string; n: number };

/** WhatsApp messages sent per person per day in the range (for the chart). */
export async function getDailyMessages(ids: string[], range: DateRange): Promise<DailyMessages[]> {
  if (ids.length === 0) return [];
  return dbSystem.query<DailyMessages>(
    `select to_char(m.created_at at time zone 'Asia/Kolkata', 'YYYY-MM-DD') as day, ${MESSAGE_SENDER} as user_id, count(*)::int as n
       from public.whatsapp_messages m
       ${BROADCAST_SENDER_JOIN}
      where ${MESSAGE_SENDER} = any($1::uuid[]) and m.direction = 'out' and m.deleted_at is null
        and ${inRange("m.created_at", "$2", "$3")}
      group by 1, 2
      order by 1`,
    [ids, range.from, range.to],
  );
}

/** Activity by hour of day (India time) across the chosen people, 0-23. */
export async function getHourly(ids: string[], range: DateRange): Promise<number[]> {
  const hours = Array<number>(24).fill(0);
  if (ids.length === 0) return hours;
  const rows = await dbSystem.query<{ hour: number; n: number }>(
    `select extract(hour from l.occurred_at at time zone 'Asia/Kolkata')::int as hour, count(*)::int as n
       from public.activity_log l
      where l.actor_id = any($1::uuid[]) and l.outcome = 'success' and l.action not like 'auth.%'
        and ${inRange("l.occurred_at", "$2", "$3")}
      group by 1`,
    [ids, range.from, range.to],
  );
  for (const row of rows) hours[row.hour] = row.n;
  return hours;
}

// --------------------------------------------------------------------- feed

/** Everyday work, the feed and the CSV for admins. Security events are for the super admin panel. */
export const WORK_PREFIXES = ["contact.", "note.", "follow_up.", "portfolio.", "message.", "group.", "section.", "template.", "broadcast."];

export type FeedFilters = {
  memberIds: string[];
  person?: string;
  group?: string;
  range: DateRange;
  /** Super admins' CSV also holds sign-ins, exports and the like. */
  workOnly?: boolean;
};

export type FeedRow = {
  id: number;
  occurred_at: string;
  actor_id: string | null;
  actor_name: string | null;
  actor_email: string | null;
  actor_role: string | null;
  action: string;
  entity_type: string | null;
  contact_id: string | null;
  outcome: string;
  details: string | null;
  ip: string | null;
  /** The account the entry is about (a failed sign-in to it, a role change on it). */
  target_email?: string | null;
  entity_id?: string | null;
};

function feedWhere(filters: FeedFilters): { sql: string; params: unknown[] } {
  const params: unknown[] = [];
  const where: string[] = [];
  const add = (value: unknown) => {
    params.push(value);
    return `$${params.length}`;
  };
  if (filters.person && isUuid(filters.person) && filters.memberIds.includes(filters.person)) {
    where.push(`l.actor_id = ${add(filters.person)}::uuid`);
  } else {
    where.push(`l.actor_id = any(${add(filters.memberIds)}::uuid[])`);
  }
  const from = add(filters.range.from);
  const to = add(filters.range.to);
  where.push(inRange("l.occurred_at", from, to));
  if (filters.workOnly !== false) {
    const prefixes = WORK_PREFIXES.filter((p) => !filters.group || p === `${filters.group}.`);
    where.push(`(${prefixes.map((p) => `l.action like ${add(`${p}%`)}`).join(" or ") || "false"})`);
    // Opening a contact is far too frequent for a list; the person page shows "Contacts opened".
    where.push("l.action <> 'contact.view'");
  }
  return { sql: where.join(" and "), params };
}

export async function getFeed(
  filters: FeedFilters,
  page: { number: number; size: number },
): Promise<{ rows: FeedRow[]; total: number; page: number }> {
  if (filters.memberIds.length === 0) return { rows: [], total: 0, page: 1 };
  const { sql, params } = feedWhere(filters);
  const total = (await dbSystem.one<{ n: number }>(`select count(*)::int as n from public.activity_log l where ${sql}`, params)).n;
  // A page past the end shows the last page.
  const pageNumber = Math.min(Math.max(1, Math.floor(page.number)), Math.max(1, Math.ceil(total / page.size)));
  const rows = await dbSystem.query<FeedRow>(
    `select l.id, l.occurred_at, l.actor_id, a.name as actor_name, a.email as actor_email, l.actor_role,
            l.action, l.entity_type, l.contact_id, l.outcome, l.details, l.ip
       from public.activity_log l
       left join public.crm_users a on a.id = l.actor_id
      where ${sql}
      order by l.occurred_at desc, l.id desc
      limit ${Math.floor(page.size)} offset ${(pageNumber - 1) * Math.floor(page.size)}`,
    params,
  );
  return { rows, total, page: pageNumber };
}

/** Section names, for describing "moved to section" entries. */
export async function sectionNames(): Promise<Map<string, string>> {
  const map = new Map<string, string>();
  for (const s of await dbSystem.query<{ id: string; name: string }>("select id, name from public.contact_sections")) {
    map.set(s.id, s.name);
  }
  return map;
}

export type ContactInfo = { name: string | null; deleted: boolean };

/**
 * Names for the contacts an entry is about. A user only gets the ones they may
 * still see (entries about a contact they lost access to show no name).
 */
export async function contactInfo(principal: Principal, ids: string[]): Promise<Map<string, ContactInfo>> {
  const map = new Map<string, ContactInfo>();
  const unique = [...new Set(ids)];
  const allowed = principal.role === "user" ? await filterVisibleContactIds(principal, unique) : unique;
  if (allowed.length === 0) return map;
  const rows = await dbSystem.query<{ id: string; name: string | null; deleted_at: string | null }>(
    "select id, name, deleted_at from public.contacts where id = any($1::uuid[])",
    [allowed],
  );
  for (const c of rows) map.set(c.id, { name: c.name, deleted: c.deleted_at !== null });
  return map;
}

// ----------------------------------------------------------- security panel

export const SECURITY_ACTIONS_SQL = `(
  l.action in ('auth.login_failed', 'auth.login_blocked', 'auth.reauth_failed', 'security.rate_limited', 'contact.delete', 'contact.erased', 'contact.import', 'settings.update', 'retention.run')
  or l.action like 'export.%' or l.action like 'backup.%' or l.action like 'access.%' or l.action like 'user.%'
  or l.action like 'contact.bulk_%'
  or (l.action = 'auth.login' and (extract(hour from l.occurred_at at time zone 'Asia/Kolkata') < 6
                                    or extract(hour from l.occurred_at at time zone 'Asia/Kolkata') >= 23))
)`;

export type SecurityCounts = {
  failed_logins: number;
  lockouts: number;
  exports: number;
  backups: number;
  bulk_deletes: number;
  odd_hour_logins: number;
  access_changes: number;
};

/** Super admin only: caller checks the role. */
export async function getSecurityCounts(range: DateRange): Promise<SecurityCounts> {
  return dbSystem.one<SecurityCounts>(
    `select count(*) filter (where l.action in ('auth.login_failed', 'auth.reauth_failed'))::int as failed_logins,
            count(*) filter (where l.action = 'auth.login_blocked')::int as lockouts,
            count(*) filter (where l.action like 'export.%')::int as exports,
            count(*) filter (where l.action like 'backup.%')::int as backups,
            count(*) filter (where l.action = 'contact.delete')::int as bulk_deletes,
            count(*) filter (where l.action = 'auth.login'
                               and (extract(hour from l.occurred_at at time zone 'Asia/Kolkata') < 6
                                    or extract(hour from l.occurred_at at time zone 'Asia/Kolkata') >= 23))::int as odd_hour_logins,
            count(*) filter (where l.action like 'access.%')::int as access_changes
       from public.activity_log l
      where ${inRange("l.occurred_at", "$1", "$2")}`,
    [range.from, range.to],
  );
}

export async function getSecurityFeed(range: DateRange, limit = 25): Promise<FeedRow[]> {
  return dbSystem.query<FeedRow>(
    `select l.id, l.occurred_at, l.actor_id, a.name as actor_name, a.email as actor_email, l.actor_role,
            l.action, l.entity_type, l.entity_id, t.email as target_email, l.contact_id, l.outcome, l.details, l.ip
       from public.activity_log l
       left join public.crm_users a on a.id = l.actor_id
       left join public.crm_users t on l.entity_type = 'user' and t.id::text = l.entity_id
      where ${inRange("l.occurred_at", "$1", "$2")} and ${SECURITY_ACTIONS_SQL}
      order by l.occurred_at desc, l.id desc
      limit ${Math.floor(limit)}`,
    [range.from, range.to],
  );
}
