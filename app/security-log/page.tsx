import type { Metadata } from "next";
import Link from "next/link";
import { ArrowLeft } from "lucide-react";
import { PaginationControls } from "@/components/pagination-controls";
import { SecurityLogFilters } from "@/components/security-log-filters";
import { ACTIVITY_ACTIONS } from "@/lib/activity";
import { requireRole } from "@/lib/auth";
import { minRole } from "@/lib/permissions";
import { db } from "@/lib/db";
import { decryptJson } from "@/lib/encryption";
import { getTotalPages, parsePage } from "@/lib/pagination";
import { isUuid, pageClause } from "@/lib/sql";

export const metadata: Metadata = {
  title: "Security log",
};

const PAGE_SIZE = 50;

/** Plain-language names for the logged events. */
const ACTION_LABELS: Record<string, string> = {
  "auth.login": "Signed in",
  "auth.login_failed": "Sign-in refused",
  "auth.login_blocked": "Sign-in refused (login switched off)",
  "auth.code_sent": "Sign-in code emailed",
  "auth.logout": "Signed out",
  "auth.password_changed": "Password changed",
  "auth.reauth_failed": "Password check refused",
  "user.create": "Login added",
  "user.password_reset": "Password reset (script)",
  "user.delete": "Login removed",
  "backup.create": "Backup made",
  "backup.download": "Backup downloaded",
  "backup.upload": "Backup file uploaded",
  "backup.restore": "Backup restored",
  "export.contacts": "Contacts exported",
  "contact.delete": "Contact deleted",
  "contact.import": "Contacts imported",
  "contact.bulk_tags": "Tags changed (bulk)",
  "contact.bulk_update": "Contacts updated from file",
  "contact.section_move": "Contacts moved to section",
  "broadcast.send": "Broadcast sent",
  "broadcast.schedule": "Broadcast scheduled",
  "broadcast.delete": "Broadcast deleted",
  "settings.update": "Settings changed",
};

const GROUPS: Array<{ value: string; label: string }> = [
  { value: "auth", label: "Sign-ins and passwords" },
  { value: "user", label: "Logins added or removed" },
  { value: "backup", label: "Backups" },
  { value: "export", label: "Exports" },
  { value: "contact", label: "Contacts" },
  { value: "broadcast", label: "Broadcasts" },
  { value: "settings", label: "Settings" },
];

type SearchParams = { page?: string; event?: string; person?: string; from?: string; to?: string; outcome?: string };

type LogRow = {
  id: number;
  occurred_at: string;
  actor_id: string | null;
  actor_name: string | null;
  actor_email: string | null;
  action: string;
  entity_type: string | null;
  entity_id: string | null;
  target_email: string | null;
  contact_id: string | null;
  outcome: string;
  details: string | null;
  ip: string | null;
  user_agent: string | null;
};

const DATE = /^\d{4}-\d{2}-\d{2}$/;

function formatTime(iso: string) {
  return new Date(iso).toLocaleString("en-IN", {
    timeZone: "Asia/Kolkata",
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
}

function formatValue(value: unknown): string {
  if (value === null || value === undefined) return "—";
  if (Array.isArray(value)) return value.length > 5 ? `${value.length} items` : value.map(formatValue).join(", ");
  if (typeof value === "object") {
    return Object.entries(value as Record<string, unknown>)
      .map(([k, v]) => `${k} ${formatValue(v)}`)
      .join(", ");
  }
  return String(value);
}

type Details = Record<string, unknown> | "unreadable" | null;

/** The stored details (decrypted JSON). A value that can't be read never breaks the page. */
function readDetails(details: string | null): Details {
  if (!details) return null;
  try {
    const parsed = decryptJson<Record<string, unknown>>(details);
    return parsed && typeof parsed === "object" ? parsed : null;
  } catch {
    return "unreadable";
  }
}

/**
 * The details as "key: value" pairs. Contact ids are left out (shown as names);
 * a section id is shown as the section's name.
 */
function describeDetails(details: Details, sections: Map<string, string>): string {
  if (details === "unreadable") return "(details could not be read)";
  if (!details) return "";
  return Object.entries(details)
    .filter(([key]) => key !== "ids" || !Array.isArray(details.ids))
    .map(([key, value]) => {
      if (key === "sectionId") {
        const name = typeof value === "string" ? sections.get(value) : null;
        return `section: ${value === null ? "no section" : (name ?? "a removed section")}`;
      }
      return `${key}: ${formatValue(value)}`;
    })
    .join(" · ");
}

/** The contacts an entry is about: its own contact, or the ids of a bulk change. */
function contactIdsOf(row: { contact_id: string | null; action: string }, details: Details): string[] {
  if (row.contact_id) return [row.contact_id];
  if (row.action.startsWith("contact.") && details && details !== "unreadable" && Array.isArray(details.ids)) {
    return details.ids.filter((id): id is string => typeof id === "string" && isUuid(id));
  }
  return [];
}

const MAX_CONTACT_NAMES = 5;

/** The address a request came from. "::1" / 127.0.0.1 is the same computer (local testing). */
function describeIp(ip: string | null): string {
  if (!ip) return "—";
  if (ip === "::1" || ip === "127.0.0.1" || ip === "::ffff:127.0.0.1") return "This computer";
  return ip;
}

export default async function SecurityLogPage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const query = await searchParams;
  await requireRole(minRole("security_log.view"));

  const event = GROUPS.some((g) => g.value === query.event) || ACTIVITY_ACTIONS.includes(query.event as never)
    ? query.event!
    : "";
  const person = query.person && isUuid(query.person) ? query.person : "";
  const from = query.from && DATE.test(query.from) ? query.from : "";
  const to = query.to && DATE.test(query.to) ? query.to : "";
  const outcome = ["success", "failed", "denied"].includes(query.outcome ?? "") ? query.outcome! : "";

  const params: unknown[] = [];
  const where: string[] = [];
  if (event) {
    params.push(event.includes(".") ? event : `${event}.%`);
    where.push(event.includes(".") ? `l.action = $${params.length}` : `l.action like $${params.length}`);
  }
  if (person) {
    params.push(person);
    // The person who did it, or the account it was about (e.g. failed sign-ins to it).
    where.push(`(l.actor_id = $${params.length} or (l.entity_type = 'user' and l.entity_id = $${params.length}::text))`);
  }
  if (from) {
    params.push(from);
    where.push(`l.occurred_at >= ($${params.length}::date::timestamp at time zone 'Asia/Kolkata')`);
  }
  if (to) {
    params.push(to);
    where.push(`l.occurred_at < (($${params.length}::date + 1)::timestamp at time zone 'Asia/Kolkata')`);
  }
  if (outcome) {
    params.push(outcome);
    where.push(`l.outcome = $${params.length}`);
  }
  const whereSql = where.length ? `where ${where.join(" and ")}` : "";

  let rows: LogRow[];
  let totalCount: number;
  let page: number;
  let people: Array<{ id: string; name: string | null; email: string }>;
  // Names of the contacts the entries are about; a deleted contact has no page to open.
  const contacts = new Map<string, { name: string | null; deleted: boolean }>();
  const sections = new Map<string, string>();
  try {
    totalCount = (await db.one<{ n: number }>(`select count(*)::int as n from public.activity_log l ${whereSql}`, params)).n;
    page = Math.min(parsePage(query.page), getTotalPages(totalCount, PAGE_SIZE));
    const pageParams = [...params];
    rows = await db.query<LogRow>(
      `select l.id, l.occurred_at, l.actor_id, a.name as actor_name, a.email as actor_email,
              l.action, l.entity_type, l.entity_id, t.email as target_email, l.contact_id,
              l.outcome, l.details, l.ip, l.user_agent
         from public.activity_log l
         left join public.crm_users a on a.id = l.actor_id
         left join public.crm_users t on l.entity_type = 'user' and t.id::text = l.entity_id
         ${whereSql}
        order by l.occurred_at desc, l.id desc
        ${pageClause(pageParams, page, PAGE_SIZE)}`,
      pageParams,
    );
    people = await db.query("select id, name, email from public.crm_users order by email");
    for (const section of await db.query<{ id: string; name: string }>("select id, name from public.contact_sections")) {
      sections.set(section.id, section.name);
    }
    // Only the names shown are fetched: a bulk change can carry thousands of
    // ids, of which each row shows MAX_CONTACT_NAMES (the rest as "and N more").
    const ids = [
      ...new Set(rows.flatMap((row) => contactIdsOf(row, readDetails(row.details)).slice(0, MAX_CONTACT_NAMES))),
    ];
    if (ids.length) {
      const found = await db.query<{ id: string; name: string | null; deleted_at: string | null }>(
        "select id, name, deleted_at from public.contacts where id = any($1::uuid[])",
        [ids],
      );
      for (const c of found) contacts.set(c.id, { name: c.name, deleted: c.deleted_at !== null });
    }
  } catch (err) {
    console.error("[security log] could not load:", err instanceof Error ? err.message : err);
    return (
      <div className="p-4 sm:p-6 lg:p-8">
        <h1 className="text-2xl font-semibold">Security log</h1>
        <p className="mt-2 text-destructive">The security log could not be loaded.</p>
      </div>
    );
  }

  return (
    <div className="flex min-h-0 flex-col p-4 sm:p-6 lg:p-8">
      <Link
        href="/settings"
        className="inline-flex w-fit items-center gap-1 text-sm text-muted-foreground hover:text-foreground"
      >
        <ArrowLeft className="h-4 w-4" />
        Settings
      </Link>
      <h1 className="mt-2 text-2xl font-semibold">Security log</h1>
      <p className="mt-1 text-sm text-muted-foreground">
        Who signed in, and who backed up, restored, exported, deleted or changed data in bulk. Entries can&apos;t be
        changed or deleted. Times are India time.
      </p>

      <SecurityLogFilters
        groups={GROUPS.map((group) => ({
          ...group,
          actions: ACTIVITY_ACTIONS.filter((a) => a.startsWith(`${group.value}.`)).map((action) => ({
            value: action,
            label: ACTION_LABELS[action] ?? action,
          })),
        }))}
        people={people.map((p) => ({ value: p.id, label: p.name ? `${p.name} (${p.email})` : p.email }))}
        current={{ event, person, outcome, from, to }}
      />

      <div className="mt-4 overflow-x-auto rounded-xl border bg-card">
        <table className="w-full min-w-[760px] text-sm">
          <thead className="border-b bg-muted/40 text-left text-xs text-muted-foreground">
            <tr>
              <th className="px-3 py-2 font-medium">When</th>
              <th className="px-3 py-2 font-medium">Who</th>
              <th className="px-3 py-2 font-medium">What</th>
              <th className="px-3 py-2 font-medium">Details</th>
              <th className="px-3 py-2 font-medium" title="The internet (IP) address the request came from">
                IP address
              </th>
            </tr>
          </thead>
          <tbody>
            {rows.length === 0 && (
              <tr>
                <td colSpan={5} className="px-3 py-8 text-center text-muted-foreground">
                  Nothing recorded{where.length ? " for these filters" : " yet"}.
                </td>
              </tr>
            )}
            {rows.map((row) => {
              let who = "System";
              if (row.actor_id) who = row.actor_name || row.actor_email || "Removed login";
              else if (row.user_agent?.startsWith("script:")) who = `Server script (${row.user_agent.slice(8).trim()})`;
              else if (row.action === "backup.create") who = "Nightly job";
              else if (row.action.startsWith("auth.")) who = "Not signed in";
              const parsed = readDetails(row.details);
              const details = describeDetails(parsed, sections);
              const contactIds = contactIdsOf(row, parsed);
              const about = row.entity_type === "user" && row.target_email && row.actor_id !== row.entity_id
                ? `Account: ${row.target_email}`
                : "";
              return (
                <tr key={row.id} className="border-b last:border-b-0 align-top">
                  <td className="whitespace-nowrap px-3 py-2 text-muted-foreground">{formatTime(row.occurred_at)}</td>
                  <td className="px-3 py-2">{who}</td>
                  <td className="px-3 py-2">
                    <span className="font-medium">{ACTION_LABELS[row.action] ?? row.action}</span>
                    {row.outcome !== "success" && (
                      <span className="ml-2 rounded-full bg-destructive/10 px-2 py-0.5 text-xs font-medium text-destructive">
                        {row.outcome === "denied" ? "Refused" : "Failed"}
                      </span>
                    )}
                  </td>
                  <td className="max-w-[420px] px-3 py-2 text-xs text-muted-foreground break-words">
                    {[about, details].filter(Boolean).join(" · ") || (contactIds.length ? "" : "—")}
                    {contactIds.length > 0 && (
                      <div className="mt-1 flex flex-wrap gap-x-2 gap-y-0.5">
                        {contactIds.slice(0, MAX_CONTACT_NAMES).map((id) => {
                          const contact = contacts.get(id);
                          const name = contact?.name || "Unnamed contact";
                          if (!contact) return <span key={id}>(contact no longer in the CRM)</span>;
                          return contact.deleted ? (
                            <span key={id} title="This contact was deleted, so it has no page to open.">
                              {name} <span className="text-destructive">(deleted)</span>
                            </span>
                          ) : (
                            <Link key={id} href={`/contacts/${id}`} className="underline underline-offset-2">
                              {name}
                            </Link>
                          );
                        })}
                        {contactIds.length > MAX_CONTACT_NAMES && (
                          <span>and {contactIds.length - MAX_CONTACT_NAMES} more</span>
                        )}
                      </div>
                    )}
                  </td>
                  <td className="whitespace-nowrap px-3 py-2 text-xs text-muted-foreground">{describeIp(row.ip)}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      <PaginationControls page={page} totalCount={totalCount} pageSize={PAGE_SIZE} itemLabel="entries" />
    </div>
  );
}
