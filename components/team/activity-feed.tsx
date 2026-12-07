// scope: checked-by-caller: contact names come from contactInfo() in lib/team.ts, which hides contacts a user may not see.
import Link from "next/link";
import { ACTION_LABELS } from "@/lib/activity-labels";
import { contactIdsOf, describeDetails, formatTime, MAX_CONTACT_NAMES, readDetails } from "@/lib/activity-format";
import type { Principal } from "@/lib/auth";
import { contactInfo, sectionNames, type FeedRow } from "@/lib/team";

/** The activity list used on /team and /team/[userId]: newest first, contacts as links. */
export async function ActivityFeed({
  principal,
  rows,
  showPerson = true,
  empty = "Nothing recorded for these filters.",
}: {
  principal: Principal;
  rows: FeedRow[];
  showPerson?: boolean;
  empty?: string;
}) {
  const parsed = rows.map((row) => ({ row, details: readDetails(row.details) }));
  const ids = parsed.flatMap(({ row, details }) => contactIdsOf(row, details).slice(0, MAX_CONTACT_NAMES));
  const [contacts, sections] = await Promise.all([contactInfo(principal, ids), sectionNames()]);

  if (rows.length === 0) {
    return <p className="rounded-xl border bg-card px-4 py-8 text-center text-sm text-muted-foreground">{empty}</p>;
  }

  return (
    <ul className="divide-y rounded-xl border bg-card">
      {parsed.map(({ row, details }) => {
        const contactIds = contactIdsOf(row, details);
        const text = describeDetails(details, sections);
        return (
          <li key={row.id} className="flex flex-col gap-0.5 px-4 py-2.5 text-sm sm:flex-row sm:items-baseline sm:gap-3">
            <span className="shrink-0 text-xs text-muted-foreground sm:w-44">{formatTime(row.occurred_at)}</span>
            <div className="min-w-0 flex-1">
              {showPerson && row.actor_id && (
                <Link href={`/team/${row.actor_id}`} className="font-medium hover:underline">
                  {row.actor_name || row.actor_email || "Removed login"}
                </Link>
              )}
              {showPerson && row.actor_id ? " · " : ""}
              <span>{ACTION_LABELS[row.action] ?? row.action}</span>
              {row.outcome !== "success" && (
                <span className="ml-2 rounded-full bg-destructive/10 px-2 py-0.5 text-xs font-medium text-destructive">
                  {row.outcome === "denied" ? "Refused" : "Failed"}
                </span>
              )}
              {contactIds.length > 0 && (
                <span className="text-muted-foreground">
                  {" on "}
                  {contactIds.slice(0, MAX_CONTACT_NAMES).map((id, i) => {
                    const contact = contacts.get(id);
                    const sep = i > 0 ? ", " : "";
                    if (!contact) {
                      // A user may have lost access; for an admin the contact is simply gone.
                      return (
                        <span key={id}>
                          {sep}
                          {principal.role === "user" ? "a contact you can't open" : "a contact no longer in the CRM"}
                        </span>
                      );
                    }
                    if (contact.deleted) return <span key={id}>{sep}{contact.name || "Unnamed contact"} (deleted)</span>;
                    return (
                      <span key={id}>
                        {sep}
                        <Link href={`/contacts/${id}`} className="text-foreground underline underline-offset-2">
                          {contact.name || "Unnamed contact"}
                        </Link>
                      </span>
                    );
                  })}
                  {contactIds.length > MAX_CONTACT_NAMES && ` and ${contactIds.length - MAX_CONTACT_NAMES} more`}
                </span>
              )}
              {text && <p className="mt-0.5 break-words text-xs text-muted-foreground">{text}</p>}
            </div>
          </li>
        );
      })}
    </ul>
  );
}
