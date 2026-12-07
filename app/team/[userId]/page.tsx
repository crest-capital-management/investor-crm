// scope: checked-by-caller: limited to teamMembers(principal) and contactScope(principal, ...).
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft } from "lucide-react";
import { ActivityFeed } from "@/components/team/activity-feed";
import { percent, StatCard } from "@/components/team/stat-card";
import { TeamFilters } from "@/components/team/team-filters";
import { PaginationControls } from "@/components/pagination-controls";
import { contactScope } from "@/lib/access";
import { requireAuthFast } from "@/lib/auth";
import { dbAs } from "@/lib/db";
import { can } from "@/lib/permissions";
import { parsePage } from "@/lib/pagination";
import { isRole, ROLE_LABELS } from "@/lib/roles";
import { isUuid } from "@/lib/sql";
import { BROADCAST_SENDER_JOIN, getFeed, getMemberStats, MESSAGE_SENDER, parseRange, teamMembers } from "@/lib/team";

export const metadata: Metadata = {
  title: "Team activity",
};

const PAGE_SIZE = 25;

type SearchParams = { range?: string; from?: string; to?: string; page?: string };

type Overdue = { id: string; contact_id: string; contact_name: string | null; due_date: string; message: string | null };
type Opened = { contact_id: string; contact_name: string | null; times: number; last_at: string };
type Sent = {
  id: string;
  contact_id: string;
  contact_name: string | null;
  message_text: string | null;
  created_at: string;
  status: string | null;
};

function formatWhen(value: string | null): string {
  if (!value) return "Never";
  return new Date(value).toLocaleString("en-IN", {
    timeZone: "Asia/Kolkata",
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  });
}

/**
 * One person's activity (admin hierarchy step 5): numbers, overdue follow-ups,
 * contacts they opened, their latest messages and a timeline. Everything is
 * limited to the people (teamMembers) and contacts (contactScope) the viewer
 * may see.
 */
export default async function PersonActivityPage({
  params,
  searchParams,
}: {
  params: Promise<{ userId: string }>;
  searchParams: Promise<SearchParams>;
}) {
  const { userId } = await params;
  const query = await searchParams;
  const { principal } = await requireAuthFast();
  if (!isUuid(userId)) notFound();

  const members = await teamMembers(principal);
  const member = members.find((m) => m.id === userId);
  if (!member) notFound();

  const range = parseRange(query);
  const supervisor = can(principal.role, "team.view");
  const isMe = member.id === principal.id;
  const name = member.name || member.email;

  const overdueParams: unknown[] = [userId];
  const overdueScope = contactScope(principal, overdueParams, "f.contact_id");
  const openedParams: unknown[] = [userId, range.from, range.to];
  const openedScope = contactScope(principal, openedParams, "l.contact_id");
  const sentParams: unknown[] = [userId, range.from, range.to];
  const sentScope = contactScope(principal, sentParams, "m.contact_id");

  let stats: Awaited<ReturnType<typeof getMemberStats>>;
  let feed: Awaited<ReturnType<typeof getFeed>>;
  let overdue: Overdue[];
  let opened: Opened[];
  let sent: Sent[];
  try {
    [stats, feed, overdue, opened, sent] = await Promise.all([
      getMemberStats([userId], range),
      getFeed({ memberIds: [userId], person: userId, range }, { number: parsePage(query.page), size: PAGE_SIZE }),
      dbAs(principal).query<Overdue>(
        `select f.id, f.contact_id, c.name as contact_name, f.due_date, f.message
           from public.follow_ups f join public.contacts c on c.id = f.contact_id and c.deleted_at is null
          where coalesce(f.assigned_to, f.created_by) = $1 and f.deleted_at is null and not coalesce(f.is_done, false)
            and f.due_date < (now() at time zone 'Asia/Kolkata')::date and ${overdueScope}
          order by f.due_date limit 20`,
        overdueParams,
      ),
      dbAs(principal).query<Opened>(
        `select l.contact_id, c.name as contact_name, count(*)::int as times, max(l.occurred_at) as last_at
           from public.activity_log l join public.contacts c on c.id = l.contact_id and c.deleted_at is null
          where l.actor_id = $1 and l.action = 'contact.view'
            and l.occurred_at >= ($2::date::timestamp at time zone 'Asia/Kolkata')
            and l.occurred_at < (($3::date + 1)::timestamp at time zone 'Asia/Kolkata') and ${openedScope}
          group by l.contact_id, c.name order by max(l.occurred_at) desc limit 15`,
        openedParams,
      ),
      dbAs(principal).query<Sent>(
        `select m.id, m.contact_id, c.name as contact_name, m.message_text, m.created_at, m.status
           from public.whatsapp_messages m
           ${BROADCAST_SENDER_JOIN}
           join public.contacts c on c.id = m.contact_id and c.deleted_at is null
          where ${MESSAGE_SENDER} = $1 and m.direction = 'out' and m.deleted_at is null
            and m.created_at >= ($2::date::timestamp at time zone 'Asia/Kolkata')
            and m.created_at < (($3::date + 1)::timestamp at time zone 'Asia/Kolkata') and ${sentScope}
          order by m.created_at desc limit 15`,
        sentParams,
      ),
    ]);
  } catch (err) {
    console.error("[team person] could not load:", err instanceof Error ? err.message : err);
    return (
      <div className="p-4 sm:p-6 lg:p-8">
        <h1 className="text-2xl font-semibold">{name}</h1>
        <p className="mt-2 text-destructive">The activity could not be loaded.</p>
      </div>
    );
  }
  const s = stats[0];

  return (
    <div className="flex min-h-0 flex-col p-4 sm:p-6 lg:p-8">
      <Link href="/team" className="inline-flex w-fit items-center gap-1 text-sm text-muted-foreground hover:text-foreground">
        <ArrowLeft className="h-4 w-4" />
        {supervisor ? "Team activity" : "My activity"}
      </Link>
      <h1 className="mt-2 text-2xl font-semibold">
        {name}
        {isMe && <span className="ml-2 text-sm font-normal text-muted-foreground">(you)</span>}
      </h1>
      <p className="mt-1 text-sm text-muted-foreground">
        {isRole(member.role) ? ROLE_LABELS[member.role] : member.role}
        {member.status === "disabled" ? " · login switched off" : ""} · Last active {formatWhen(s?.last_active_at ?? null)} ·
        Showing {range.from === range.to ? range.from : `${range.from} to ${range.to}`}.{" "}
        {supervisor && member.role === "user" && (
          <Link href={`/users/${member.id}/access`} className="underline underline-offset-2">
            Which contacts they can see
          </Link>
        )}
      </p>

      <TeamFilters current={{ range: range.preset, from: range.from, to: range.to, person: "", kind: "" }} />

      {s && (
        <div className="mt-5 grid grid-cols-2 gap-3 md:grid-cols-4 xl:grid-cols-6">
          <StatCard label="Messages sent" value={s.sent} />
          <StatCard label="Read rate" value={percent(s.read, s.sent)} hint={`Delivered or read: ${percent(s.delivered_or_read, s.sent)}`} />
          <StatCard label="Contacts who replied" value={s.replies} />
          <StatCard label="Notes added" value={s.notes} />
          <StatCard label="Follow-ups done" value={s.followups_done} hint={`${s.followups_overdue} overdue now`} />
          <StatCard label="Contacts added / edited" value={`${s.contacts_added} / ${s.contacts_edited}`} hint={`${s.contacts_viewed} opened`} />
        </div>
      )}

      <div className="mt-6 grid gap-4 lg:grid-cols-3">
        <section className="rounded-xl border bg-card p-4">
          <h2 className="text-base font-semibold">Overdue follow-ups</h2>
          {overdue.length === 0 ? (
            <p className="mt-2 text-sm text-muted-foreground">None.</p>
          ) : (
            <ul className="mt-2 space-y-2 text-sm">
              {overdue.map((f) => (
                <li key={f.id}>
                  <Link href={`/contacts/${f.contact_id}`} className="font-medium underline-offset-2 hover:underline">
                    {f.contact_name || "Unnamed contact"}
                  </Link>
                  <span className="text-xs text-destructive"> · due {f.due_date}</span>
                  {f.message && <p className="line-clamp-2 text-xs text-muted-foreground">{f.message}</p>}
                </li>
              ))}
            </ul>
          )}
        </section>
        <section className="rounded-xl border bg-card p-4">
          <h2 className="text-base font-semibold">Contacts opened</h2>
          {opened.length === 0 ? (
            <p className="mt-2 text-sm text-muted-foreground">None in this period.</p>
          ) : (
            <ul className="mt-2 space-y-1.5 text-sm">
              {opened.map((o) => (
                <li key={o.contact_id} className="flex justify-between gap-2">
                  <Link href={`/contacts/${o.contact_id}`} className="truncate font-medium underline-offset-2 hover:underline">
                    {o.contact_name || "Unnamed contact"}
                  </Link>
                  <span className="shrink-0 text-xs text-muted-foreground">{formatWhen(o.last_at)}</span>
                </li>
              ))}
            </ul>
          )}
        </section>
        <section className="rounded-xl border bg-card p-4">
          <h2 className="text-base font-semibold">Latest messages sent</h2>
          {sent.length === 0 ? (
            <p className="mt-2 text-sm text-muted-foreground">None in this period.</p>
          ) : (
            <ul className="mt-2 space-y-2 text-sm">
              {sent.map((m) => (
                <li key={m.id}>
                  <Link href={`/contacts/${m.contact_id}`} className="font-medium underline-offset-2 hover:underline">
                    {m.contact_name || "Unnamed contact"}
                  </Link>
                  <span className="text-xs text-muted-foreground">
                    {" · "}
                    {formatWhen(m.created_at)}
                    {m.status ? ` · ${m.status}` : ""}
                  </span>
                  <p className="line-clamp-2 text-xs text-muted-foreground">{m.message_text || "(file or template)"}</p>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>

      <section className="mt-6">
        <h2 className="text-base font-semibold">Timeline</h2>
        <div className="mt-2">
          <ActivityFeed principal={principal} rows={feed.rows} showPerson={false} />
        </div>
        <PaginationControls page={feed.page} totalCount={feed.total} pageSize={PAGE_SIZE} itemLabel="entries" />
      </section>
    </div>
  );
}
