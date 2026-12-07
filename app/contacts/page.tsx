import type { Metadata } from "next";
import { contactScope, groupScope } from "@/lib/access";
import { requireAuthFast } from "@/lib/auth";
import { can } from "@/lib/permissions";
import { AddContactDialog } from "@/components/add-contact-dialog";
import type { ContactRow } from "@/components/contact-details-dialog";
import { ImportContactsDialog } from "@/components/import-contacts-dialog";
import { UpdateContactsDialog } from "@/components/update-contacts-dialog";
import { ContactsExplorer } from "@/components/contacts-explorer";
import { dbAs } from "@/lib/db";
import { PAGE_SIZE, getTotalPages, parsePage } from "@/lib/pagination";
import { getUnreadCountsByContact } from "@/lib/unread";
import { CONTACT_GROUPS_COLUMN } from "@/lib/contact-queries";
import { pageClause, param } from "@/lib/sql";
import { contactsMatching } from "@/lib/contact-filter";
import { messagePreview, tagMatch } from "@/lib/pii";
import { INVESTOR_TAGS } from "@/lib/tags";
import { contactIdsVisibleTo, listAccessUsers } from "@/lib/user-access";
import { loadSectionsInfo } from "@/lib/sections";
import { ALL_SECTIONS, parseSectionParam, sectionCondition, type SectionsInfo } from "@/lib/section-filter";

export const metadata: Metadata = {
  title: "Contacts",
};

export default async function ContactsPage({
  searchParams,
}: {
  searchParams: Promise<{ search?: string; tags?: string; page?: string; section?: string; visible?: string }>;
}) {
  const resolvedSearchParams = await searchParams;
  const search = resolvedSearchParams.search?.trim() ?? "";
  const tagsParam = resolvedSearchParams.tags?.trim() ?? "";
  const selectedTags = tagsParam
    ? tagsParam.split(",").map((t) => t.trim()).filter(Boolean)
    : [];
  const requestedPage = parsePage(resolvedSearchParams.page);

  const { principal } = await requireAuthFast();

  let contacts: ContactRow[] = [];
  let filteredCount = 0;
  let page = requestedPage;
  let totalContacts = 0;
  let investors = 0;
  let taggedContacts = 0;
  let totalGroups = 0;
  let unreadCounts: Record<string, number> = {};
  let loadError: string | null = null;
  let sectionsInfo: SectionsInfo | null = null;
  let section = ALL_SECTIONS;
  // "Visible to" filter (admins and up): a user id, or "none" for contacts no user has been given.
  const canFilterByUser = can(principal.role, "access.manage");
  const visibleParam = canFilterByUser ? (resolvedSearchParams.visible?.trim() ?? "") : "";
  let accessUsers: { id: string; label: string }[] = [];
  let visible = "";

  try {
    sectionsInfo = await loadSectionsInfo(principal);
    section = parseSectionParam(resolvedSearchParams.section, sectionsInfo);

    // The section, search and tag filter, shared by the filtered count and the page of contacts.
    const filterParams: unknown[] = [];
    // Users see only their contacts (lib/access.ts); admins all.
    const conditions = ["c.deleted_at is null", contactScope(principal, filterParams)];
    const inSectionSql = sectionCondition(section, filterParams);
    if (inSectionSql) conditions.push(inSectionSql);
    if (canFilterByUser) {
      accessUsers = await listAccessUsers();
      const ids = visibleParam ? await contactIdsVisibleTo(visibleParam) : null;
      if (ids) {
        visible = visibleParam;
        conditions.push(`c.id = any(${param(filterParams, ids)}::uuid[])`);
      }
    }
    if (selectedTags.length > 0) conditions.push(tagMatch("c.", filterParams, selectedTags));
    if (search) {
      // Name and phone are encrypted: the search runs on the decrypted values, then filters by id.
      const matches = await contactsMatching(conditions.join(" and "), filterParams, search);
      conditions.push(`c.id = any(${param(filterParams, matches.map((row) => row.id))}::uuid[])`);
    }
    const where = conditions.join(" and ");

    // The overview cards count the chosen section only.
    const statsParams: unknown[] = [];
    const statsSection = sectionCondition(section, statsParams);
    const statsScope = contactScope(principal, statsParams);
    const statsWhere = `c.deleted_at is null and ${statsScope}${statsSection ? ` and ${statsSection}` : ""}`;
    const groupsScope = groupScope(principal, statsParams);
    const isInvestor = tagMatch("c.", statsParams, INVESTOR_TAGS);

    const [filtered, stats, unread] = await Promise.all([
      dbAs(principal).one<{ count: number }>(`select count(*)::int as count from public.contacts c where ${where}`, filterParams),
      dbAs(principal).one<{ total: number; investors: number; tagged: number; groups: number }>(
        `select
           (select count(*)::int from public.contacts c where ${statsWhere}) as total,
           (select count(*)::int from public.contacts c where ${statsWhere} and ${isInvestor}) as investors,
           (select count(*)::int from public.contacts c where ${statsWhere} and c.tags <> '{}') as tagged,
           (select count(*)::int from public.groups g where ${groupsScope}) as groups`,
        statsParams,
      ),
      getUnreadCountsByContact(principal),
    ]);
    unreadCounts = unread;

    filteredCount = filtered.count;
    totalContacts = stats.total;
    investors = stats.investors;
    taggedContacts = stats.tagged;
    totalGroups = stats.groups;

    // Clamp so a stale or hand-typed ?page=999 shows the last page instead of erroring.
    page = Math.min(requestedPage, getTotalPages(filteredCount));

    // Most recent chat first, like WhatsApp; "id" is a tie-breaker so rows
    // never shuffle between pages.
    const pageParams = [...filterParams];
    const paging = pageClause(pageParams, page, PAGE_SIZE);
    contacts = await dbAs(principal).query<ContactRow>(
      `select c.id, c.name, c.phone, c.email, c.company, c.tags, c.date_saved, c.notes,
              c.last_message_at, c.last_message_text, c.last_message_direction,${sectionsInfo ? " c.section_id," : ""}
              ${CONTACT_GROUPS_COLUMN}
         from public.contacts c
        where ${where}
        order by c.last_message_at desc nulls last, c.date_saved desc, c.id asc
        ${paging}`,
      pageParams,
    ).then((rows) => rows.map((row) => ({ ...row, last_message_text: messagePreview(row.last_message_text) })));
  } catch (err) {
    loadError = err instanceof Error ? err.message : "Contacts could not be loaded.";
  }

  if (loadError) {
    return (
      <div className="p-4 sm:p-6 lg:p-8">
        <h1 className="text-2xl font-semibold">Contacts</h1>
        <p className="mt-2 text-destructive">
          Error loading contacts: {loadError}
        </p>
      </div>
    );
  }

  // New contacts go into the section being viewed (or the first section on "All").
  const defaultSectionId =
    sectionsInfo?.sections.find((s) => s.id === section)?.id ?? sectionsInfo?.sections[0]?.id ?? null;

  return (
    <div className="flex min-h-0 flex-col p-4 sm:p-6 lg:p-8">
      {/* Header */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-2xl font-semibold">Contacts</h1>
          <p className="mt-1 text-sm text-muted-foreground">
            Manage and search your contacts.
          </p>
        </div>

        <div className="flex items-center gap-2">
          {can(principal.role, "contacts.import") && (
            <>
              <UpdateContactsDialog />
              <ImportContactsDialog sections={sectionsInfo?.sections} defaultSectionId={defaultSectionId} />
            </>
          )}
          <AddContactDialog sections={sectionsInfo?.sections} defaultSectionId={defaultSectionId} />
        </div>
      </div>

      {/* Overview */}
      <div className="mt-3 grid shrink-0 grid-cols-2 gap-3 lg:grid-cols-4">
        {[
          { label: "Total Contacts", value: totalContacts },
          { label: "Investors", value: investors },
          { label: "Tagged Contacts", value: taggedContacts },
          { label: "Groups", value: totalGroups },
        ].map((metric) => (
          <div
            key={metric.label}
            className="flex h-18 flex-col justify-center rounded-lg border bg-background px-4 py-3"
          >
            <p className="text-2xl font-semibold tracking-tight">
              {metric.value}
            </p>
            <p className="mt-1 text-sm text-muted-foreground">
              {metric.label}
            </p>
          </div>
        ))}
      </div>

      {/* Search, tag filter, table and paging (instant once all contacts are loaded) */}
      <ContactsExplorer
        // A new address from outside the list (a sidebar tag link, back/forward)
        // restarts it with that search, tags and page.
        key={`${search}|${tagsParam}|${page}|${section}|${visible}`}
        sectionsInfo={sectionsInfo}
        initialSection={section}
        serverContacts={contacts}
        serverFilteredCount={filteredCount}
        unreadCounts={unreadCounts}
        initialSearch={search}
        initialTags={selectedTags}
        initialPage={page}
        accessUsers={accessUsers}
        initialVisible={visible}
      />
    </div>
  );
}
