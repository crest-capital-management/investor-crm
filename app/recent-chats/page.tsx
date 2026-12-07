// scope: checked-by-caller: getRecentChats() limits every chat with contactScope(principal, ...).
import type { Metadata } from "next";
import Link from "next/link";
import { ArrowDownLeft, ArrowUpRight } from "lucide-react";
import { PaginationControls } from "@/components/pagination-controls";
import { RecentChatsSenderFilter } from "@/components/recent-chats-sender-filter";
import { requireAuthFast } from "@/lib/auth";
import { can } from "@/lib/permissions";
import { parsePage } from "@/lib/pagination";
import { CHAT_TABS, getRecentChats, parseTab, type RecentChat } from "@/lib/recent-chats";
import { isUuid } from "@/lib/sql";
import { teamMembers } from "@/lib/team";
import { cn } from "@/lib/utils";

export const metadata: Metadata = {
  title: "Recent chats",
};

const PAGE_SIZE = 50;

type SearchParams = { tab?: string; sender?: string; page?: string };

function formatWhen(value: string): string {
  const date = new Date(value);
  return `${date.toLocaleDateString("en-IN", { timeZone: "Asia/Kolkata", day: "numeric", month: "short" })} · ${date.toLocaleTimeString("en-IN", { timeZone: "Asia/Kolkata", hour: "numeric", minute: "2-digit", hour12: true })}`;
}

const STATUS_LABEL: Record<string, string> = {
  sent: "Sent",
  delivered: "Delivered",
  read: "Read",
  failed: "Failed",
};

function senderLabel(chat: RecentChat): string {
  if (chat.out_sender_name) return chat.out_sender_name;
  if (chat.out_origin === "auto_reply") return "Auto-reply";
  if (chat.out_origin === "broadcast") return "Broadcast";
  return chat.out_at ? "Not recorded" : "—";
}

/**
 * Recent chats (admin hierarchy step 5b): every chat with a message in the
 * period, newest message first (incoming or outgoing). Tabs: Today, Last 24
 * hours, Last 7 days, Not replied (we wrote in the last 7 days and the client
 * has not answered since).
 */
export default async function RecentChatsPage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const query = await searchParams;
  const { principal } = await requireAuthFast();
  const tab = parseTab(query.tab);
  const supervisor = can(principal.role, "team.view");

  const members = supervisor ? await teamMembers(principal) : [];
  // Only a person this viewer may see can be chosen.
  const sender = supervisor && query.sender && isUuid(query.sender) && members.some((m) => m.id === query.sender) ? query.sender : "";

  let result: Awaited<ReturnType<typeof getRecentChats>>;
  try {
    result = await getRecentChats(principal, { tab, sender, page: parsePage(query.page), pageSize: PAGE_SIZE });
  } catch (err) {
    console.error("[recent chats] could not load:", err instanceof Error ? err.message : err);
    return (
      <div className="p-4 sm:p-6 lg:p-8">
        <h1 className="text-2xl font-semibold">Recent chats</h1>
        <p className="mt-2 text-destructive">The chats could not be loaded. Please refresh the page or try again in a minute.</p>
      </div>
    );
  }

  const tabHref = (key: string) => {
    const qs = new URLSearchParams();
    if (key !== "today") qs.set("tab", key);
    if (sender) qs.set("sender", sender);
    const text = qs.toString();
    return text ? `/recent-chats?${text}` : "/recent-chats";
  };

  return (
    <div className="flex min-h-0 flex-col p-4 sm:p-6 lg:p-8">
      <h1 className="text-2xl font-semibold">Recent chats</h1>
      <p className="mt-1 text-sm text-muted-foreground">
        WhatsApp chats with a message in the period, newest message first, whichever way it went. Times are India time.
        {principal.role === "user" ? " You see the chats of your own contacts." : ""}
      </p>

      <div className="mt-4 flex flex-wrap items-end gap-3">
        <nav className="flex rounded-lg border bg-card p-0.5" aria-label="Period">
          {CHAT_TABS.map((t) => (
            <Link
              key={t.key}
              href={tabHref(t.key)}
              aria-current={tab === t.key ? "page" : undefined}
              className={cn(
                "rounded-md px-3 py-1 text-sm font-medium transition-colors",
                tab === t.key ? "bg-accent text-accent-foreground" : "text-muted-foreground hover:text-foreground",
              )}
            >
              {t.label}
            </Link>
          ))}
        </nav>
        {supervisor && members.length > 1 && (
          <RecentChatsSenderFilter
            people={members.map((m) => ({ value: m.id, label: m.name || m.email }))}
            current={sender}
          />
        )}
      </div>
      {tab === "not_replied" && (
        <p className="mt-2 text-xs text-muted-foreground">
          Chats where we sent a message in the last 7 days and the client has not written back since. Clients waiting for
          our reply are under Unread Messages.
        </p>
      )}

      <div className="mt-4 overflow-x-auto rounded-xl border bg-card">
        <table className="w-full min-w-[820px] text-sm">
          <thead className="border-b bg-muted/40 text-left text-xs text-muted-foreground">
            <tr>
              <th className="px-3 py-2 font-medium">Contact</th>
              <th className="px-3 py-2 font-medium">Last message</th>
              <th className="px-3 py-2 font-medium" title="Who sent our latest message to this client">
                Last sent by
              </th>
              <th className="px-3 py-2 font-medium">When</th>
              <th className="px-3 py-2 font-medium">Status</th>
            </tr>
          </thead>
          <tbody>
            {result.rows.length === 0 && (
              <tr>
                <td colSpan={5} className="px-3 py-10 text-center text-muted-foreground">
                  No chats for this period{sender ? " and sender" : ""}.
                </td>
              </tr>
            )}
            {result.rows.map((chat) => (
              <tr key={chat.contact_id} className="border-b align-top last:border-b-0 hover:bg-muted/20">
                <td className="px-3 py-2.5">
                  <Link href={`/contacts/${chat.contact_id}`} className="font-medium hover:underline">
                    {chat.name || "Unnamed contact"}
                  </Link>
                  <p className="text-xs text-muted-foreground">{chat.phone}</p>
                </td>
                <td className="max-w-[360px] px-3 py-2.5">
                  <p className="flex items-start gap-1.5 text-muted-foreground">
                    {chat.last_direction === "in" ? (
                      <ArrowDownLeft className="mt-0.5 size-3.5 shrink-0 text-emerald-600" aria-label="From the client" />
                    ) : (
                      <ArrowUpRight className="mt-0.5 size-3.5 shrink-0" aria-label="From us" />
                    )}
                    <span className="line-clamp-2 break-words">
                      {chat.last_text?.trim() || (chat.last_has_media ? "[Media message]" : "No text")}
                    </span>
                  </p>
                </td>
                <td className="px-3 py-2.5 text-muted-foreground">{senderLabel(chat)}</td>
                <td className="whitespace-nowrap px-3 py-2.5 text-muted-foreground">{formatWhen(chat.last_at)}</td>
                <td className="px-3 py-2.5">
                  <div className="flex flex-wrap gap-1.5">
                    {chat.last_direction === "in" ? (
                      <span className="rounded-full bg-emerald-500/10 px-2 py-0.5 text-xs font-medium text-emerald-700 dark:text-emerald-300">
                        Client wrote last
                      </span>
                    ) : (
                      <span className="rounded-full bg-muted px-2 py-0.5 text-xs font-medium text-muted-foreground">
                        {chat.out_status ? (STATUS_LABEL[chat.out_status] ?? chat.out_status) : "Sent"}
                      </span>
                    )}
                    {chat.out_at && (
                      <span
                        className={cn(
                          "rounded-full px-2 py-0.5 text-xs font-medium",
                          chat.replied
                            ? "bg-emerald-500/10 text-emerald-700 dark:text-emerald-300"
                            : "bg-amber-500/10 text-amber-700 dark:text-amber-300",
                        )}
                      >
                        {chat.replied ? "Client replied" : "No reply yet"}
                      </span>
                    )}
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <PaginationControls page={result.page} totalCount={result.total} pageSize={PAGE_SIZE} itemLabel="chats" />
    </div>
  );
}
