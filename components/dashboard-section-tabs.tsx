"use client";

import { useTransition } from "react";
import { usePathname, useRouter } from "next/navigation";

import { cn } from "@/lib/utils";
import { ALL_SECTIONS, NO_SECTION, type SectionsInfo } from "@/lib/section-filter";

/**
 * Section tabs for the dashboard charts (e.g. Girish, Nixon, All): the same
 * tabs as the Contacts list, without Manage sections. The choice lives in the
 * address (?section=), so the server draws the charts for that section.
 */
export function DashboardSectionTabs({ info, value }: { info: SectionsInfo; value: string }) {
  const router = useRouter();
  const pathname = usePathname();
  const [pending, startTransition] = useTransition();

  const tabs = [
    ...info.sections.map((section) => ({ value: section.id, label: section.name, count: section.count })),
    ...(info.noSection > 0 ? [{ value: NO_SECTION, label: "No section", count: info.noSection }] : []),
    { value: ALL_SECTIONS, label: "All", count: info.total },
  ];

  function handleChange(next: string) {
    const href = next === ALL_SECTIONS ? pathname : `${pathname}?section=${encodeURIComponent(next)}`;
    // Keep the scroll position: the charts are at the bottom of the page.
    startTransition(() => router.push(href, { scroll: false }));
  }

  return (
    <div
      role="tablist"
      aria-label="Sections"
      aria-busy={pending}
      className={cn("flex w-fit flex-wrap gap-1 rounded-lg bg-muted p-1", pending && "opacity-70")}
    >
      {tabs.map((tab) => {
        const active = tab.value === value;
        return (
          <button
            key={tab.value}
            type="button"
            role="tab"
            aria-selected={active}
            onClick={() => handleChange(tab.value)}
            className={cn(
              "rounded-md px-3 py-1.5 text-sm font-medium transition-colors",
              active ? "bg-background text-foreground shadow-sm" : "text-muted-foreground hover:text-foreground",
            )}
          >
            {tab.label}
            <span className="ml-1.5 text-xs tabular-nums opacity-70">{tab.count.toLocaleString("en-IN")}</span>
          </button>
        );
      })}
    </div>
  );
}
