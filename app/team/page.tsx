// scope: checked-by-caller: every number is limited to teamMembers(principal); users only ever see themselves.
import type { Metadata } from "next";
import Link from "next/link";
import { Download } from "lucide-react";
import { ActivityFeed } from "@/components/team/activity-feed";
import { MessagesChart } from "@/components/team/messages-chart";
import { percent, StatCard } from "@/components/team/stat-card";
import { TeamFilters } from "@/components/team/team-filters";
import { PaginationControls } from "@/components/pagination-controls";
import { ACTION_LABELS } from "@/lib/activity-labels";
import { formatTime } from "@/lib/activity-format";
import { requireAuthFast, type Principal } from "@/lib/auth";
import { can } from "@/lib/permissions";
import { parsePage } from "@/lib/pagination";
import { isRole, ROLE_LABELS } from "@/lib/roles";
import { isUuid } from "@/lib/sql";
import {
  getDailyMessages,
  getFeed,
  getHourly,
  getMemberStats,
  getSecurityCounts,
  getSecurityFeed,
  parseRange,
  type DateRange,
  teamMembers,
} from "@/lib/team";

export const metadata: Metadata = {
  title: "Team activity",
};

const PAGE_SIZE = 25;

const KINDS = [
  { value: "message", label: "WhatsApp messages" },
  { value: "note", label: "Meeting notes" },
  { value: "follow_up", label: "Follow-ups" },
  { value: "contact", label: "Contacts" },
  { value: "portfolio", label: "Portfolio updates" },
  { value: "group", label: "Groups" },
  { value: "section", label: "Sections" },
  { value: "template", label: "Templates" },
  { value: "broadcast", label: "Broadcasts" },
];

type SearchParams = { range?: string; from?: string; to?: string; person?: string; kind?: string; page?: string };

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

function label(m: { name: string | null; email: string }) {
  return m.name || m.email;
}

async function loadTeam(
  principal: Principal,
  query: SearchParams,
  range: DateRange,
  kind: string,
  supervisor: boolean,
  isSuper: boolean,
) {
  const members = await teamMembers(principal);
  const person = supervisor && query.person && isUuid(query.person) && members.some((m) => m.id === query.person) ? query.person : "";
  const chosenIds = person ? [person] : members.map((m) => m.id);

  const [stats, daily, hourly, feed, securityCounts, securityFeed] = await Promise.all([
    getMemberStats(chosenIds, range),
    getDailyMessages(chosenIds, range),
    getHourly(chosenIds, range),
    getFeed(
      { memberIds: members.map((m) => m.id), person, group: kind, range },
      { number: parsePage(query.page), size: PAGE_SIZE },
    ),
    isSuper ? getSecurityCounts(range) : Promise.resolve(null),
    isSuper ? getSecurityFeed(range) : Promise.resolve([]),
  ]);
  return { members, person, stats, daily, hourly, feed, securityCounts, securityFeed };
}

/**
 * Team activity (admin hierarchy step 5; admin-hierarchy-plan.md §6.3).
 * Super admins see everyone, admins see users and admins, users see only their
 * own work ("My activity").
 */
export default async function TeamPage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const query = await searchParams;
  const { principal } = await requireAuthFast();
  const supervisor = can(principal.role, "team.view");
  const isSuper = principal.role === "super_admin";

  const range = parseRange(query);
  const kind = KINDS.some((k) => k.value === query.kind) ? query.kind! : "";

  let data: Awaited<ReturnType<typeof loadTeam>>;
  try {
    data = await loadTeam(principal, query, range, kind, supervisor, isSuper);
  } catch (err) {
    console.error("[team] could not load:", err instanceof Error ? err.message : err);
    return (
      <div className="p-4 sm:p-6 lg:p-8">
        <h1 className="text-2xl font-semibold">{supervisor ? "Team activity" : "My activity"}</h1>
        <p className="mt-2 text-destructive">The activity could not be loaded.</p>
      </div>
    );
  }
  const { members, person, stats, daily, hourly, feed, securityCounts, securityFeed } = data;

  const total = (pick: (s: (typeof stats)[number]) => number) => stats.reduce((sum, s) => sum + pick(s), 0);
  const sent = total((s) => s.sent);
  const rangeText = range.from === range.to ? range.from : `${range.from} to ${range.to}`;

  // Chart data: one row per day, one key per person.
  const chartPeople = stats.filter((s) => s.sent > 0).map((s) => ({ key: s.id, label: label(s) }));
  const days = new Map<string, Record<string, string | number>>();
  for (const row of daily) {
    const entry = days.get(row.day) ?? { day: row.day.slice(5) };
    entry[row.user_id] = row.n;
    days.set(row.day, entry);
  }
  const chartData = [...days.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([, v]) => v);
  const maxHour = Math.max(1, ...hourly);

  const exportParams = new URLSearchParams({ from: range.from, to: range.to });
  if (person) exportParams.set("person", person);
  if (kind) exportParams.set("kind", kind);

  return (
    <div className="flex min-h-0 flex-col p-4 sm:p-6 lg:p-8">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div>
          <h1 className="text-2xl font-semibold">{supervisor ? "Team activity" : "My activity"}</h1>
          <p className="mt-1 text-sm text-muted-foreground">
            {supervisor
              ? isSuper
                ? "What everyone has done in the CRM."
                : "What users and admins have done in the CRM."
              : "What you have done in the CRM."}{" "}
            Times are India time. Showing {rangeText}.
          </p>
        </div>
        {can(principal.role, "team.export") && (
          <a
            href={`/api/export/activity?${exportParams.toString()}`}
            className="inline-flex h-8 w-fit items-center gap-1.5 rounded-lg border bg-card px-3 text-sm font-medium hover:bg-accent"
          >
            <Download className="size-3.5" />
            Download as CSV
          </a>
        )}
      </div>

      <TeamFilters
        current={{ range: range.preset, from: range.from, to: range.to, person, kind }}
        people={supervisor ? members.map((m) => ({ value: m.id, label: label(m) })) : undefined}
        kinds={KINDS}
      />

      <div className="mt-5 grid grid-cols-2 gap-3 md:grid-cols-4 xl:grid-cols-6">
        {supervisor && <StatCard label="People active" value={stats.filter((s) => s.active_in_range).length} hint={`of ${stats.length}`} />}
        <StatCard label="Messages sent" value={sent} />
        <StatCard
          label="Read rate"
          value={percent(total((s) => s.read), sent)}
          hint={`Delivered or read: ${percent(total((s) => s.delivered_or_read), sent)}`}
        />
        <StatCard label="Contacts who replied" value={total((s) => s.replies)} />
        <StatCard label="Notes added" value={total((s) => s.notes)} />
        <StatCard label="Follow-ups done" value={total((s) => s.followups_done)} hint={`${total((s) => s.followups_overdue)} overdue now`} />
        <StatCard
          label="Contacts added / edited"
          value={`${total((s) => s.contacts_added)} / ${total((s) => s.contacts_edited)}`}
        />
      </div>

      {supervisor && (
        <section className="mt-6">
          <h2 className="text-base font-semibold">By person</h2>
          <div className="mt-2 overflow-x-auto rounded-xl border bg-card">
            <table className="w-full min-w-[960px] text-sm">
              <thead className="border-b bg-muted/40 text-left text-xs text-muted-foreground">
                <tr>
                  <th className="px-3 py-2 font-medium">Person</th>
                  <th className="px-3 py-2 font-medium">Role</th>
                  <th className="px-3 py-2 font-medium">Last active</th>
                  <th className="px-3 py-2 font-medium">Msgs sent</th>
                  <th
                    className="px-3 py-2 font-medium"
                    title="First figure: share of messages delivered or read (includes the read ones). Second figure: share read."
                  >
                    Delivered or read / read
                  </th>
                  <th className="px-3 py-2 font-medium" title="Contacts who wrote back after a message they sent">
                    Replies
                  </th>
                  <th className="px-3 py-2 font-medium">Notes</th>
                  <th className="px-3 py-2 font-medium">Follow-ups done / overdue</th>
                  <th className="px-3 py-2 font-medium">Contacts added / edited</th>
                  <th className="px-3 py-2 font-medium">Contacts opened</th>
                </tr>
              </thead>
              <tbody>
                {stats.map((s) => (
                  <tr key={s.id} className={`border-b last:border-b-0 ${s.status === "disabled" ? "opacity-60" : ""}`}>
                    <td className="px-3 py-2.5">
                      <Link href={`/team/${s.id}`} className="font-medium underline-offset-2 hover:underline">
                        {label(s)}
                      </Link>
                      {s.status === "disabled" && <span className="ml-2 text-xs text-muted-foreground">(switched off)</span>}
                    </td>
                    <td className="px-3 py-2.5 text-muted-foreground">{isRole(s.role) ? ROLE_LABELS[s.role] : s.role}</td>
                    <td className="whitespace-nowrap px-3 py-2.5 text-muted-foreground">{formatWhen(s.last_active_at)}</td>
                    <td className="px-3 py-2.5 tabular-nums">{s.sent}</td>
                    <td className="px-3 py-2.5 tabular-nums text-muted-foreground">
                      {percent(s.delivered_or_read, s.sent)} / {percent(s.read, s.sent)}
                    </td>
                    <td className="px-3 py-2.5 tabular-nums">{s.replies}</td>
                    <td className="px-3 py-2.5 tabular-nums">{s.notes}</td>
                    <td className="px-3 py-2.5 tabular-nums">
                      {s.followups_done} /{" "}
                      <span className={s.followups_overdue > 0 ? "font-medium text-destructive" : ""}>{s.followups_overdue}</span>
                    </td>
                    <td className="px-3 py-2.5 tabular-nums">
                      {s.contacts_added} / {s.contacts_edited}
                    </td>
                    <td className="px-3 py-2.5 tabular-nums">{s.contacts_viewed}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="mt-2 text-xs text-muted-foreground">
            Follow-ups count for the person they are assigned to, or who created them; ones saved before names were
            recorded have no person. Messages include broadcasts.
          </p>
        </section>
      )}

      <div className="mt-6 grid gap-4 lg:grid-cols-3">
        <section className="rounded-xl border bg-card p-4 lg:col-span-2">
          <h2 className="text-base font-semibold">Messages sent per day</h2>
          {chartData.length === 0 ? (
            <p className="py-10 text-center text-sm text-muted-foreground">No WhatsApp messages sent in this period.</p>
          ) : (
            <MessagesChart data={chartData} people={chartPeople} />
          )}
        </section>
        <section className="rounded-xl border bg-card p-4">
          <h2 className="text-base font-semibold">Busiest hours</h2>
          <p className="mt-0.5 text-xs text-muted-foreground">Actions by hour of the day (India time).</p>
          <div className="mt-3 grid grid-cols-6 gap-1.5">
            {hourly.map((n, hour) => (
              <div
                key={hour}
                title={`${String(hour).padStart(2, "0")}:00 — ${n} action${n === 1 ? "" : "s"}`}
                className="flex h-10 flex-col items-center justify-center rounded-md border text-[10px] text-muted-foreground"
                style={{ backgroundColor: n ? `color-mix(in oklab, var(--primary) ${Math.round((n / maxHour) * 70) + 8}%, transparent)` : undefined }}
              >
                {String(hour).padStart(2, "0")}
              </div>
            ))}
          </div>
        </section>
      </div>

      <section className="mt-6">
        <h2 className="text-base font-semibold">Activity</h2>
        <div className="mt-2">
          <ActivityFeed
            principal={principal}
            rows={feed.rows}
            showPerson={supervisor}
          />
        </div>
        <PaginationControls
          page={feed.page}
          totalCount={feed.total}
          pageSize={PAGE_SIZE}
          itemLabel="entries"
        />
      </section>

      {isSuper && securityCounts && (
        <section className="mt-8">
          <h2 className="text-base font-semibold">Security (super admin only)</h2>
          <div className="mt-2 grid grid-cols-2 gap-3 md:grid-cols-4 xl:grid-cols-7">
            <StatCard label="Failed sign-ins" value={securityCounts.failed_logins} />
            <StatCard label="Sign-ins refused" value={securityCounts.lockouts} hint="switched-off logins" />
            <StatCard label="Exports" value={securityCounts.exports} />
            <StatCard label="Backups" value={securityCounts.backups} />
            <StatCard label="Delete actions" value={securityCounts.bulk_deletes} hint="a bulk delete counts once" />
            <StatCard label="Night sign-ins" value={securityCounts.odd_hour_logins} hint="before 6 am / after 11 pm" />
            <StatCard label="Access changes" value={securityCounts.access_changes} />
          </div>
          <ul className="mt-3 divide-y rounded-xl border bg-card">
            {securityFeed.length === 0 && (
              <li className="px-4 py-6 text-center text-sm text-muted-foreground">No security events in this period.</li>
            )}
            {securityFeed.map((row) => (
              <li key={row.id} className="flex flex-col gap-0.5 px-4 py-2 text-sm sm:flex-row sm:gap-3">
                <span className="shrink-0 text-xs text-muted-foreground sm:w-44">{formatTime(row.occurred_at)}</span>
                <span>
                  <span className="font-medium">{row.actor_name || row.actor_email || "Not signed in"}</span>
                  {" · "}
                  {ACTION_LABELS[row.action] ?? row.action}
                  {row.target_email && row.entity_id !== row.actor_id && (
                    <span className="text-muted-foreground"> · account {row.target_email}</span>
                  )}
                  {row.outcome !== "success" && <span className="ml-2 text-xs text-destructive">({row.outcome === "denied" ? "refused" : "failed"})</span>}
                </span>
              </li>
            ))}
          </ul>
          <Link href="/security-log" className="mt-2 inline-block text-sm underline underline-offset-2">
            Open the full Security log
          </Link>
        </section>
      )}
    </div>
  );
}
