// scope: admin-only: broadcast recipients need broadcasts.manage (lib/permissions.ts); the query reads contact details for the people the broadcast was sent to.
import { NextResponse } from "next/server";
import ExcelJS from "exceljs";

import { dbSystem } from "@/lib/db";
import { logActivitySafe } from "@/lib/activity";
import { getPrincipalWithRole } from "@/lib/auth";
import { minRole } from "@/lib/permissions";
import { isUuid } from "@/lib/validate";
import { takeLimit, tooManyRequests } from "@/lib/rate-limit";

export const dynamic = "force-dynamic";

const HEADER = [
  "Name",
  "Phone",
  "Email",
  "Company",
  "Tags",
  "Groups",
  "Section",
  "Notes",
  "Date saved",
  "Send status",
  "Send detail",
  "Sent at (India time)",
  "WhatsApp delivery",
  "Delivery detail",
];

type RecipientExportRow = {
  name: string | null;
  phone: string | null;
  email: string | null;
  status: string;
  error: string | null;
  sent_at: string | null;
  wamid: string | null;
  company: string | null;
  tags: string[] | null;
  notes: string | null;
  date_saved: string | null;
  section_name: string | null;
  group_names: string | null;
  wa_status: string | null;
  wa_error: string | null;
};

const SEND_STATUS: Record<string, string> = {
  pending: "Waiting to send",
  sending: "Sending",
  sent: "Sent",
  skipped: "Not sent (skipped)",
  failed: "Failed",
};

/** What WhatsApp reported for a message that was accepted (lib/broadcast-delivery.ts). */
function deliveryStatus(row: RecipientExportRow): { status: string; detail: string } {
  if (row.status !== "sent") return { status: "", detail: "" };
  if (!row.wamid) return { status: "Not tracked (sent before delivery tracking)", detail: "" };
  if (row.wa_status === "read") return { status: "Read", detail: "" };
  if (row.wa_status === "delivered") return { status: "Delivered", detail: "" };
  if (row.wa_status === "failed") return { status: "Not delivered", detail: row.wa_error ?? "" };
  return { status: "Accepted by WhatsApp, no delivery report yet", detail: "" };
}

function whenIndia(iso: string | null): string {
  if (!iso) return "";
  return new Date(iso).toLocaleString("en-IN", { timeZone: "Asia/Kolkata", dateStyle: "medium", timeStyle: "short" });
}

function toCells(row: RecipientExportRow): string[] {
  const delivery = deliveryStatus(row);
  return [
    row.name ?? "",
    row.phone ?? "",
    row.email ?? "",
    row.company ?? "",
    (row.tags ?? []).join("; "),
    row.group_names ?? "",
    row.section_name ?? "",
    row.notes ?? "",
    row.date_saved?.slice(0, 10) ?? "",
    SEND_STATUS[row.status] ?? row.status,
    row.error ?? "",
    whenIndia(row.sent_at),
    delivery.status,
    delivery.detail,
  ];
}

const WIDTHS = [26, 16, 30, 26, 26, 24, 16, 40, 14, 22, 36, 20, 30, 36];

/**
 * Who a broadcast went to (or is going to), with the send result and the
 * WhatsApp delivery result for each person, as an Excel file. The recipient's
 * name, phone and email are the copy saved when the broadcast was sent; the
 * other columns are the contact's details as they are now.
 */
export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const principal = await getPrincipalWithRole(minRole("broadcasts.manage"));
  if (!principal) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const { id } = await params;
  if (!isUuid(id)) return NextResponse.json({ error: "Broadcast not found." }, { status: 404 });
  // Read with fetch by the download button, which shows the JSON error as a toast.
  const limited = await takeLimit("export", principal.id);
  if (limited) return tooManyRequests(limited);

  let rows: RecipientExportRow[];
  try {
    const exists = await dbSystem.maybeOne<{ id: string }>(
      "select id from broadcasts where id = $1 and deleted_at is null",
      [id],
    );
    if (!exists) return NextResponse.json({ error: "Broadcast not found." }, { status: 404 });

    rows = await dbSystem.query<RecipientExportRow>(
      `select br.name, br.phone, br.email, br.status, br.error, br.sent_at, br.wamid,
              c.company, c.tags, c.notes, c.date_saved,
              s.name as section_name,
              (select string_agg(g.name, '; ' order by g.name)
                 from contact_groups cg
                 join groups g on g.id = cg.group_id
                where cg.contact_id = br.contact_id) as group_names,
              wm.status as wa_status, wm.status_error as wa_error
         from broadcast_recipients br
         left join contacts c on c.id = br.contact_id
         left join contact_sections s on s.id = c.section_id
         left join whatsapp_messages wm on wm.wamid = br.wamid
        where br.broadcast_id = $1
        order by br.created_at, br.id`,
      [id],
    );
  } catch {
    return NextResponse.json({ error: "The recipient list could not be exported." }, { status: 500 });
  }

  if (rows.length === 0) {
    return NextResponse.json({ error: "This broadcast has no recipients yet." }, { status: 400 });
  }

  await logActivitySafe(principal.id, {
    action: "export.broadcast",
    entityType: "broadcast",
    entityId: id,
    details: { count: rows.length, format: "xlsx" },
  });

  const workbook = new ExcelJS.Workbook();
  workbook.creator = "CREST CRM";
  const sheet = workbook.addWorksheet("Recipients", { views: [{ state: "frozen", ySplit: 1 }] });
  sheet.columns = HEADER.map((header, i) => ({ header, key: `c${i}`, width: WIDTHS[i] }));
  // Phone numbers and dates stay text, so Excel doesn't reformat them.
  sheet.getColumn(2).numFmt = "@";
  sheet.getColumn(9).numFmt = "@";
  const headerRow = sheet.getRow(1);
  headerRow.font = { bold: true };
  headerRow.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFE5E7EB" } };
  // ExcelJS stores these as text cells, so a value starting with "=" is never run as a formula
  // (same as the contacts Excel export).
  for (const row of rows) sheet.addRow(toCells(row));
  sheet.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: HEADER.length } };
  const body = Buffer.from(await workbook.xlsx.writeBuffer());

  return new Response(new Uint8Array(body), {
    headers: {
      "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "Content-Disposition": `attachment; filename="crest-broadcast-${id.slice(0, 8)}-recipients.xlsx"`,
      "Cache-Control": "no-store",
    },
  });
}
