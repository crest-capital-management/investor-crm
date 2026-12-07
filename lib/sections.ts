import { contactScope } from "@/lib/access";
import type { Principal } from "@/lib/auth";
import { dbSystem } from "@/lib/db";
import { phoneMatch, sortByName, tagMatch } from "@/lib/pii";
import type { ContactSection, SectionsInfo } from "@/lib/section-filter";
import { isUuid } from "@/lib/validate";

/**
 * The contact sections with their contact counts, in tab order. With
 * investorTags, the counts cover investors only (for the Investors page).
 * The counts cover only the contacts the person may see.
 */
export async function loadSectionsInfo(
  principal: Principal,
  options: { investorTags?: string[] } = {},
): Promise<SectionsInfo> {
  const params: unknown[] = [];
  let extra = ` and ${contactScope(principal, params, "c.id")}`;
  if (options.investorTags) {
    extra += ` and ${tagMatch("c.", params, options.investorTags)}`;
  }
  const [sections, totals] = await Promise.all([
    dbSystem.query<{ id: string; name: string; count: number }>(
      `select s.id, s.name, count(c.id)::int as count
         from public.contact_sections s
         left join public.contacts c on c.section_id = s.id and c.deleted_at is null${extra}
        group by s.id, s.name, s.sort_order
        order by s.sort_order, lower(s.name)`,
      params,
    ),
    dbSystem.one<{ total: number; none: number }>(
      `select count(*)::int as total, count(*) filter (where c.section_id is null)::int as none
         from public.contacts c where c.deleted_at is null${extra}`,
      params,
    ),
  ]);
  return { sections, total: totals.total, noSection: totals.none };
}

/**
 * Contacts for the broadcast audience picker, each with its section, plus the
 * sections to filter by. Falls back to no sections if they are not set up yet.
 */
export async function loadBroadcastContactChoices(): Promise<{
  contacts: Array<{ id: string; name: string; phone: string; section_id: string | null }>;
  sections: ContactSection[];
}> {
  try {
    const [contacts, sections] = await Promise.all([
      dbSystem
        .query<{ id: string; name: string; phone: string; section_id: string | null }>(
          "select id, name, phone, section_id from contacts where deleted_at is null",
        )
        .then(sortByName),
      dbSystem.query<ContactSection>("select id, name from public.contact_sections order by sort_order, lower(name)"),
    ]);
    return { contacts, sections };
  } catch {
    const contacts = await dbSystem
      .query<{ id: string; name: string; phone: string }>(
        "select id, name, phone from contacts where deleted_at is null",
      )
      .then(sortByName)
      .catch(() => []);
    return { contacts: contacts.map((contact) => ({ ...contact, section_id: null })), sections: [] };
  }
}

/**
 * Puts newly saved contacts into a section: the chosen one, or the first section
 * when none (or an unknown one) was chosen. Never fails the save it follows.
 */
export async function assignNewContactsToSection(contactIds: string[], sectionId: string | null | undefined): Promise<void> {
  if (contactIds.length === 0) return;
  try {
    await dbSystem.execute(
      `update public.contacts
          set section_id = coalesce(
                (select id from public.contact_sections where id = $2::uuid),
                (select id from public.contact_sections order by sort_order, lower(name) limit 1))
        where id = any($1::uuid[])`,
      [contactIds, sectionId && isUuid(sectionId) ? sectionId : null],
    );
  } catch (err) {
    console.error("[sections] could not assign a section:", err instanceof Error ? err.message : err);
  }
}

/** The section name of the active contact with this phone, if any (for duplicate messages). */
export async function sectionNameForPhone(phone: string): Promise<string | null> {
  try {
    const params: unknown[] = [];
    const row = await dbSystem.maybeOne<{ name: string | null }>(
      `select s.name from public.contacts c
         left join public.contact_sections s on s.id = c.section_id
        where ${phoneMatch("c.", params, phone)} and c.deleted_at is null
        limit 1`,
      params,
    );
    return row?.name ?? null;
  } catch {
    return null;
  }
}

export type ContactSectionInfo = { sectionId: string | null; sections: ContactSection[] };

/** A contact's section and the list to choose from, or null if they could not be loaded. */
export async function loadContactSection(contactId: string): Promise<ContactSectionInfo | null> {
  try {
    const [row, sections] = await Promise.all([
      dbSystem.maybeOne<{ section_id: string | null }>("select section_id from public.contacts where id = $1", [contactId]),
      dbSystem.query<ContactSection>("select id, name from public.contact_sections order by sort_order, lower(name)"),
    ]);
    return { sectionId: row?.section_id ?? null, sections };
  } catch {
    return null;
  }
}
