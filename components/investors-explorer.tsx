"use client";

import { X } from "lucide-react";

import { InvestorTrackingTable, type InvestorTrackingRow } from "@/components/investor-tracking-table";
import { PaginationControls } from "@/components/pagination-controls";
import { SectionTabs } from "@/components/section-tabs";
import { ALL_SECTIONS, type SectionsInfo } from "@/lib/section-filter";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { PAGE_SIZE } from "@/lib/pagination";
import { useServerList } from "@/lib/use-server-list";

/**
 * The Investors list: search box, table and paging. The server searches and
 * pages (the browser only ever has the page on screen): each change updates
 * the address and the server sends that page.
 */
export function InvestorsExplorer({
  sectionsInfo,
  initialSection,
  serverRows,
  serverTotal,
  unreadCounts,
  initialSearch,
  initialPage,
}: {
  /** Null before the sections database change is applied (no tabs then). */
  sectionsInfo: SectionsInfo | null;
  /** The filters and page the server used for `serverRows`. */
  initialSection: string;
  serverRows: InvestorTrackingRow[];
  serverTotal: number;
  unreadCounts: Record<string, number>;
  initialSearch: string;
  initialPage: number;
}) {
  const { values, set, isPending } = useServerList(
    { search: initialSearch, section: initialSection, page: String(initialPage) },
    { search: "", section: ALL_SECTIONS, page: "1" },
  );
  const search = values.search;

  return (
    <>
      {sectionsInfo && <SectionTabs info={sectionsInfo} value={values.section} onChange={(next) => set("section", next)} />}
      <div className="relative mt-3 max-w-md">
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

      <div
        className="mt-3 flex min-h-0 flex-1 flex-col transition-opacity data-pending:opacity-60"
        data-pending={isPending ? "" : undefined}
        aria-busy={isPending}
      >
        <InvestorTrackingTable key={`${initialSearch}-${initialSection}-${initialPage}`} investors={serverRows} unreadCounts={unreadCounts} />
        <PaginationControls
          page={initialPage}
          totalCount={serverTotal}
          pageSize={PAGE_SIZE}
          itemLabel="investors"
          onPageChange={(next) => set("page", String(next))}
        />
      </div>
    </>
  );
}
