// scope: checked-by-caller: limited to teamMembers(principal); contact names go through contactInfo().
import { NextResponse } from "next/server";
import { logActivitySafe } from "@/lib/activity";
import { ACTION_LABELS } from "@/lib/activity-labels";
import { contactIdsOf, describeDetails, describeIp, readDetails } from "@/lib/activity-format";
import { getPrincipalWithRole } from "@/lib/auth";
import { csvCell } from "@/lib/csv";
import { minRole } from "@/lib/permissions";
import { isRole, ROLE_LABELS } from "@/lib/roles";
import { contactInfo, getFeed, parseRange, sectionNames, teamMembers } from "@/lib/team";
import { takeLimit, tooManyRequests } from "@/lib/rate-limit";

export const dynamic = "force-dynamic";

const PAGE = 2000;
const MAX_ROWS = 50_000;
const KINDS = ["message", "note", "follow_up", "contact", "portfolio", "group", "section", "template", "broadcast"];

const HEADER = ["When (India time)", "Person", "Role", "Event", "Outcome", "Contacts", "Details"];

function when(iso: string): string {
  return new Date(iso).toLocaleString("en-IN", { timeZone: "Asia/Kolkata", dateStyle: "medium", timeStyle: "medium" });
}

/**
 * Team activity as CSV (admin and super admin). Admins get everyday work of
 * users and admins; a super admin also gets sign-ins, exports and the rest of
 * the log, with IP addresses. The download is itself logged.
 */
export async function GET(request: Request) {
  const principal = await getPrincipalWithRole(minRole("team.export"));
  if (!principal) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const limited = await takeLimit("export", principal.id);
  if (limited) return tooManyRequests(limited, "text");

  const url = new URL(request.url);
  const range = parseRange({
    range: "custom",
    from: url.searchParams.get("from") ?? undefined,
    to: url.searchParams.get("to") ?? undefined,
  });
  const kindParam = url.searchParams.get("kind") ?? "";
  const kind = KINDS.includes(kindParam) ? kindParam : "";
  const isSuper = principal.role === "super_admin";

  try {
    const members = await teamMembers(principal);
    const person = url.searchParams.get("person") ?? "";
    // A super admin's file also holds sign-ins, exports and so on, unless a kind of work is chosen.
    const filters = { memberIds: members.map((m) => m.id), person, group: kind, range, workOnly: !isSuper || Boolean(kind) };
    const sections = await sectionNames();
    const header = isSuper ? [...HEADER, "IP address"] : HEADER;
    const lines = [header.map(csvCell).join(",")];

    let count = 0;
    for (let page = 1; count < MAX_ROWS; page++) {
      const { rows, page: shown } = await getFeed(filters, { number: page, size: PAGE });
      if (rows.length === 0 || shown !== page) break;
      const parsed = rows.map((row) => ({ row, details: readDetails(row.details) }));
      const names = await contactInfo(
        principal,
        parsed.flatMap(({ row, details }) => contactIdsOf(row, details).slice(0, 5)),
      );
      for (const { row, details } of parsed) {
        const ids = contactIdsOf(row, details);
        const contacts =
          ids
            .slice(0, 5)
            .map((id) => names.get(id)?.name || "(unnamed or hidden)")
            .join("; ") + (ids.length > 5 ? `; and ${ids.length - 5} more` : "");
        const cells = [
          when(row.occurred_at),
          row.actor_name || row.actor_email || "",
          row.actor_role && isRole(row.actor_role) ? ROLE_LABELS[row.actor_role] : "",
          ACTION_LABELS[row.action] ?? row.action,
          row.outcome,
          contacts,
          describeDetails(details, sections),
        ];
        if (isSuper) cells.push(describeIp(row.ip));
        lines.push(cells.map(csvCell).join(","));
        count++;
      }
      if (rows.length < PAGE) break;
    }

    await logActivitySafe(principal.id, {
      action: "export.activity",
      entityType: "activity",
      details: { count, from: range.from, to: range.to },
    });

    // The BOM makes Excel read the file as UTF-8.
    return new Response(new Uint8Array(Buffer.from(`﻿${lines.join("\r\n")}\r\n`, "utf8")), {
      headers: {
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": `attachment; filename="crest-activity-${range.from}-to-${range.to}.csv"`,
        "Cache-Control": "no-store",
      },
    });
  } catch (err) {
    console.error("[activity export] failed:", err instanceof Error ? err.message : err);
    return NextResponse.json({ error: "The activity could not be exported." }, { status: 500 });
  }
}
