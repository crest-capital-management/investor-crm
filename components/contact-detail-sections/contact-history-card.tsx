import { History } from "lucide-react";

import { ACTION_LABELS } from "@/lib/activity-labels";
import type { ContactHistoryEntry } from "@/lib/contact-queries";
import { ROLE_LABELS, isRole } from "@/lib/roles";

function formatWhen(iso: string) {
  return new Date(iso).toLocaleString("en-IN", {
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
    hour12: true,
  });
}

/**
 * Who did what on this contact (admins and super admins): edits, notes,
 * follow-ups, messages, opens. The latest 30; the full record is on the
 * Security log page (super admins).
 */
export function ContactHistoryCard({ history }: { history: ContactHistoryEntry[] }) {
  return (
    <div className="rounded-xl border bg-card p-4 shadow-sm sm:p-5">
      <div className="flex items-center gap-2 border-b pb-3">
        <History className="h-4 w-4 text-muted-foreground" />
        <h2 className="font-semibold text-card-foreground">History</h2>
      </div>
      {history.length === 0 ? (
        <p className="mt-3 text-sm text-muted-foreground">Nothing recorded for this contact yet.</p>
      ) : (
        <ul className="mt-3 space-y-2.5">
          {history.map((entry) => (
            <li key={entry.id} className="text-sm">
              <p>
                <span className="font-medium">{entry.actor_name ?? "System"}</span>
                {isRole(entry.actor_role) && (
                  <span className="text-xs text-muted-foreground"> ({ROLE_LABELS[entry.actor_role]})</span>
                )}{" "}
                <span className="text-muted-foreground">
                  {(ACTION_LABELS[entry.action] ?? entry.action).toLowerCase()}
                </span>
                {entry.outcome !== "success" && <span className="text-xs text-destructive"> (failed)</span>}
              </p>
              <p className="text-xs text-muted-foreground">
                {formatWhen(entry.occurred_at)}
                {entry.summary ? ` · ${entry.summary}` : ""}
              </p>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
