"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";

import type { ContactRow } from "@/components/contact-details-dialog";
import { useRole } from "@/components/role-provider";
import { Button } from "@/components/ui/button";
import { UnreadBadge } from "@/components/unread-badge";
import { GiveAccessDialog } from "@/components/users/give-access-dialog";
import { can } from "@/lib/permissions";

export type InvestorTrackingRow = ContactRow & {
  lastInteraction: string | null;
  nextFollowUp: string | null;
};

function formatDate(value: string | null) {
  if (!value) return "—";

  return new Date(`${value.slice(0, 10)}T00:00:00`).toLocaleDateString("en-IN", {
    day: "numeric",
    month: "short",
    year: "numeric",
  });
}

export function InvestorTrackingTable({
  investors,
  unreadCounts = {},
}: {
  investors: InvestorTrackingRow[];
  /** Unread WhatsApp message counts keyed by contact id. */
  unreadCounts?: Record<string, number>;
}) {
  const router = useRouter();
  const role = useRole();
  const canGiveAccess = role !== null && can(role, "access.manage");
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [accessOpen, setAccessOpen] = useState(false);
  const allSelected = investors.length > 0 && investors.every((investor) => selectedIds.has(investor.id));
  const someSelected = selectedIds.size > 0 && !allSelected;

  function toggle(id: string) {
    setSelectedIds((current) => {
      const next = new Set(current);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  }

  return (
    <>
    {canGiveAccess && (
      <GiveAccessDialog
        open={accessOpen}
        onOpenChange={setAccessOpen}
        type="contact"
        items={[...selectedIds]}
        what={`${selectedIds.size.toLocaleString("en-IN")} contact${selectedIds.size === 1 ? "" : "s"}`}
        onDone={() => setSelectedIds(new Set())}
      />
    )}
    {canGiveAccess && selectedIds.size > 0 && (
      <div className="mb-3 flex shrink-0 items-center justify-between rounded-lg border bg-background px-4 py-2.5">
        <p className="text-sm font-medium">
          {selectedIds.size} investor{selectedIds.size === 1 ? "" : "s"} selected
        </p>
        <Button type="button" variant="outline" size="sm" onClick={() => setAccessOpen(true)}>
          Give access…
        </Button>
      </div>
    )}
    <div className="min-h-0 flex-1 overflow-auto rounded-lg border bg-background">
      <div className="sm:min-w-[640px]">
        <table className="w-full border-collapse text-sm">
          <thead className="sticky top-0 z-10 bg-background">
            <tr className="border-b bg-background text-left text-muted-foreground">
              {canGiveAccess && (
                <th className="w-10 px-3 py-2.5 sm:py-3">
                  <input
                    type="checkbox"
                    checked={allSelected}
                    ref={(el) => {
                      if (el) el.indeterminate = someSelected;
                    }}
                    onChange={() => setSelectedIds(allSelected ? new Set() : new Set(investors.map((i) => i.id)))}
                    aria-label="Select all investors on this page"
                    className="size-4 cursor-pointer accent-primary"
                  />
                </th>
              )}
              <th className="w-[30%] px-3 py-2.5 sm:px-5 sm:py-3 font-medium">Name</th>
              <th className="hidden w-[25%] px-5 py-2.5 sm:table-cell sm:py-3 font-medium">Phone</th>
              <th className="hidden w-[22.5%] px-5 py-2.5 sm:table-cell sm:py-3 font-medium">Last Interaction</th>
              <th className="w-[22.5%] px-3 py-2.5 sm:px-5 sm:py-3 font-medium">Next Follow-up</th>
            </tr>
          </thead>

          <tbody>
            {investors.length ? (
              investors.map((investor) => (
                <tr
                  key={investor.id}
                  className="cursor-pointer border-b last:border-b-0 hover:bg-muted/20"
                  onClick={() => router.push(`/investors/${investor.id}`)}
                  onKeyDown={(event) => {
                    if (event.key === "Enter" || event.key === " ") {
                      event.preventDefault();
                      router.push(`/investors/${investor.id}`);
                    }
                  }}
                  tabIndex={0}
                  role="link"
                >
                  {canGiveAccess && (
                    <td className="px-3 py-2.5 sm:py-4">
                      <input
                        type="checkbox"
                        checked={selectedIds.has(investor.id)}
                        onChange={() => toggle(investor.id)}
                        onClick={(event) => event.stopPropagation()}
                        onKeyDown={(event) => event.stopPropagation()}
                        aria-label={`Select ${investor.name}`}
                        className="size-4 cursor-pointer accent-primary"
                      />
                    </td>
                  )}
                  <td className="px-3 py-2.5 sm:px-5 sm:py-4 font-medium">
                    <span className="inline-flex items-center gap-2">
                      {investor.name}
                      <UnreadBadge count={unreadCounts[investor.id]} />
                    </span>
                    <span className="mt-0.5 block text-xs font-normal text-muted-foreground sm:hidden">{investor.phone}</span>
                  </td>
                  <td className="hidden px-5 py-2.5 sm:table-cell sm:py-4">{investor.phone}</td>
                  <td className="hidden whitespace-nowrap px-5 py-2.5 sm:table-cell sm:py-4">
                    {formatDate(investor.lastInteraction)}
                  </td>
                  <td className="whitespace-nowrap px-3 py-2.5 sm:px-5 sm:py-4">
                    {formatDate(investor.nextFollowUp)}
                  </td>
                </tr>
              ))
            ) : (
              <tr>
                <td colSpan={canGiveAccess ? 5 : 4} className="px-5 py-12 text-center text-muted-foreground">
                  No investor contacts yet.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </div>
    </>
  );
}
