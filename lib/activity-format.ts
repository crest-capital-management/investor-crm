import { decryptJson } from "@/lib/encryption";
import { isUuid } from "@/lib/sql";

/**
 * Helpers that turn activity log rows into readable text. Shared by the
 * Security log page and the team activity pages / export.
 */

/** India time, e.g. "3 Dec 2026, 10:42:05 am". */
export function formatTime(iso: string) {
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

export function formatValue(value: unknown): string {
  if (value === null || value === undefined) return "—";
  if (Array.isArray(value)) return value.length > 5 ? `${value.length} items` : value.map(formatValue).join(", ");
  if (typeof value === "object") {
    return Object.entries(value as Record<string, unknown>)
      .map(([k, v]) => `${k} ${formatValue(v)}`)
      .join(", ");
  }
  return String(value);
}

export type Details = Record<string, unknown> | "unreadable" | null;

/** The stored details (decrypted JSON). A value that can't be read never breaks the page. */
export function readDetails(details: string | null): Details {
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
export function describeDetails(details: Details, sections: Map<string, string>): string {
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
export function contactIdsOf(row: { contact_id: string | null; action: string }, details: Details): string[] {
  if (row.contact_id) return [row.contact_id];
  if (row.action.startsWith("contact.") && details && details !== "unreadable" && Array.isArray(details.ids)) {
    return details.ids.filter((id): id is string => typeof id === "string" && isUuid(id));
  }
  return [];
}

export const MAX_CONTACT_NAMES = 5;

/** The address a request came from. "::1" / 127.0.0.1 is the same computer (local testing). */
export function describeIp(ip: string | null): string {
  if (!ip) return "—";
  if (ip === "::1" || ip === "127.0.0.1" || ip === "::ffff:127.0.0.1") return "This computer";
  return ip;
}
