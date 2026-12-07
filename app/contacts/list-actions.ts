// scope: checked-by-caller: contactListWhere (lib/contact-list.ts) starts with contactScope(principal).
"use server";

import { requireActionAuth } from "@/lib/auth";
import { CONTACT_LIST_ORDER, contactListWhere } from "@/lib/contact-list";
import { dbAs } from "@/lib/db";
import { loadSectionsInfo } from "@/lib/sections";
import { parseSectionParam } from "@/lib/section-filter";

const MAX_SEARCH = 200;
const MAX_TAGS = 50;

/**
 * The ids (nothing else) of every contact matching the Contacts list's
 * filters, across all pages: for "Select all N matching" and "Export current
 * results". The list itself is paged on the server, so the browser no longer
 * holds every contact. Limited to the contacts this person may see
 * (contactScope inside contactListWhere).
 */
export async function matchingContactIds(input: {
  search?: string;
  tags?: string[];
  section?: string;
  visible?: string;
}): Promise<{ ids: string[] } | { error: string }> {
  const { error: authError, principal } = await requireActionAuth();
  if (authError) return { error: "Unauthorized" };

  const search = typeof input?.search === "string" ? input.search.trim().slice(0, MAX_SEARCH) : "";
  const tags = Array.isArray(input?.tags)
    ? input.tags.filter((tag): tag is string => typeof tag === "string" && tag.trim() !== "").map((tag) => tag.trim()).slice(0, MAX_TAGS)
    : [];
  try {
    const sectionsInfo = await loadSectionsInfo(principal);
    const section = parseSectionParam(typeof input?.section === "string" ? input.section : undefined, sectionsInfo);
    const visible = typeof input?.visible === "string" ? input.visible.trim() : "";
    const { where, params } = await contactListWhere(principal, { search, tags, section, visible });
    const rows = await dbAs(principal).query<{ id: string }>(
      `select c.id from public.contacts c where ${where} order by ${CONTACT_LIST_ORDER}`,
      params,
    );
    return { ids: rows.map((row) => row.id) };
  } catch {
    return { error: "The matching contacts could not be loaded." };
  }
}
