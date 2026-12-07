"use client";

import { X } from "lucide-react";

import { matchingContactIds } from "@/app/contacts/list-actions";
import type { ContactRow } from "@/components/contact-details-dialog";
import { ContactsTable } from "@/components/contacts-table";
import { ExportContactsMenu, type ExportOption } from "@/components/export-contacts-menu";
import { PaginationControls } from "@/components/pagination-controls";
import { SectionTabs } from "@/components/section-tabs";
import { ALL_SECTIONS, type SectionsInfo } from "@/lib/section-filter";
import { TagFilter } from "@/components/tag-filter";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { PAGE_SIZE } from "@/lib/pagination";
import { useServerList } from "@/lib/use-server-list";
import { useRole } from "@/components/role-provider";
import { can } from "@/lib/permissions";
import { NOT_VISIBLE_TO_ANY } from "@/lib/access-choice";

const ANYONE = "all";

/**
 * The Contacts list: search box, tag filter, table and paging. The server
 * searches and pages (the browser only ever has the page on screen): each
 * change updates the address and the server sends that page.
 */
export function ContactsExplorer({
  sectionsInfo,
  initialSection,
  serverContacts,
  serverFilteredCount,
  unreadCounts,
  initialSearch,
  initialTags,
  initialPage,
  accessUsers = [],
  initialVisible = "",
}: {
  /** Null before the sections database change is applied (no tabs then). */
  sectionsInfo: SectionsInfo | null;
  /** The filters and page the server used for `serverContacts`. */
  initialSection: string;
  serverContacts: ContactRow[];
  serverFilteredCount: number;
  unreadCounts: Record<string, number>;
  initialSearch: string;
  initialTags: string[];
  initialPage: number;
  /** Admins and up: the people the "Visible to" filter offers. */
  accessUsers?: { id: string; label: string }[];
  /** The "Visible to" choice from the address ("" for none). */
  initialVisible?: string;
}) {
  const role = useRole();
  const canExport = role !== null && can(role, "contacts.export");
  const canFilterByUser = role !== null && can(role, "access.manage");

  const appliedTags = initialTags.join(",");
  const { values, set, isPending } = useServerList(
    { search: initialSearch, tags: appliedTags, section: initialSection, visible: initialVisible, page: String(initialPage) },
    { search: "", tags: "", section: ALL_SECTIONS, visible: "", page: "1" },
  );
  const search = values.search;
  const tags = values.tags ? values.tags.split(",") : [];
  const section = values.section;
  const visible = values.visible;

  // Every matching id (ids only), for "Select all" and "Export current results", asked for when needed.
  async function loadMatchingIds(): Promise<string[] | null> {
    const result = await matchingContactIds({ search: initialSearch, tags: initialTags, section: initialSection, visible: initialVisible });
    return "ids" in result ? result.ids : null;
  }

  // Export choices: the current section/search/filter results (when one is applied), or everything.
  const isFiltered = Boolean(initialSearch) || initialTags.length > 0 || initialSection !== ALL_SECTIONS || Boolean(initialVisible);
  const total = serverFilteredCount.toLocaleString("en-IN");
  const exportOptions: ExportOption[] = [
    ...(isFiltered
      ? [
          { label: `Current results (${total}) · Excel`, format: "xlsx" as const, loadIds: loadMatchingIds, fileLabel: "filtered" as const },
          { label: `Current results (${total}) · CSV`, format: "csv" as const, loadIds: loadMatchingIds, fileLabel: "filtered" as const },
        ]
      : []),
    { label: "All contacts · Excel", format: "xlsx" as const },
    { label: "All contacts · CSV", format: "csv" as const },
  ];

  return (
    <>
      {sectionsInfo && <SectionTabs info={sectionsInfo} value={section} onChange={(next) => set("section", next)} />}
      <div className="mt-3 flex flex-wrap items-center gap-2.5 sm:gap-3">
        <div className="relative w-full max-w-md sm:w-80">
          <Input
            value={search}
            onChange={(event) => set("search", event.target.value)}
            placeholder="Search by name, phone, or email..."
            aria-label="Search by name, phone, or email"
            className="h-10 pr-9"
          />
          {search && (
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              onClick={() => set("search", "")}
              aria-label="Clear search"
              className="absolute right-2 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
            >
              <X className="size-3.5" />
            </Button>
          )}
        </div>
        <TagFilter selectedTags={tags} onTagsChange={(next) => set("tags", next.join(","))} />
        {canFilterByUser && (
          <Select
            value={visible || ANYONE}
            items={{
              [ANYONE]: "Visible to: anyone",
              [NOT_VISIBLE_TO_ANY]: "Not visible to any user",
              ...Object.fromEntries(accessUsers.map((u) => [u.id, `Visible to: ${u.label}`])),
            }}
            onValueChange={(value) => set("visible", value === ANYONE ? "" : String(value))}
          >
            <SelectTrigger className="h-10 w-56" aria-label="Visible to">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={ANYONE}>Visible to: anyone</SelectItem>
              <SelectItem value={NOT_VISIBLE_TO_ANY}>Not visible to any user</SelectItem>
              {accessUsers.map((u) => (
                <SelectItem key={u.id} value={u.id}>
                  Visible to: {u.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        )}
        {canExport && <ExportContactsMenu options={exportOptions} />}
      </div>

      <div
        className="mt-3 flex min-h-0 flex-1 flex-col transition-opacity data-pending:opacity-60"
        data-pending={isPending ? "" : undefined}
        aria-busy={isPending}
      >
        <ContactsTable
          key={`${initialSearch}-${appliedTags}-${initialSection}-${initialVisible}-${initialPage}`}
          sections={sectionsInfo?.sections}
          contacts={serverContacts}
          loadMatchingIds={loadMatchingIds}
          totalMatching={serverFilteredCount}
          unreadCounts={unreadCounts}
          search={initialSearch}
        />
        <PaginationControls
          page={initialPage}
          totalCount={serverFilteredCount}
          pageSize={PAGE_SIZE}
          onPageChange={(next) => set("page", String(next))}
        />
      </div>
    </>
  );
}
