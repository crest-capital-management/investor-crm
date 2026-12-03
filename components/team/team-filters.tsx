"use client";

import { usePathname, useRouter } from "next/navigation";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

const RANGES = [
  { value: "today", label: "Today" },
  { value: "7d", label: "7 days" },
  { value: "30d", label: "30 days" },
  { value: "custom", label: "Custom" },
] as const;

type Option = { value: string; label: string };

const FIELD =
  "h-8 rounded-lg border border-input bg-transparent px-2 text-sm outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50";

/**
 * Date range, person and kind-of-work filters for the team pages. The choice
 * lives in the address (?range=…&person=…), so the page is a plain server render.
 */
export function TeamFilters({
  current,
  people,
  kinds,
}: {
  current: { range: string; from: string; to: string; person: string; kind: string };
  /** Left out when the viewer can only see themselves. */
  people?: Option[];
  kinds?: Option[];
}) {
  const router = useRouter();
  const pathname = usePathname();
  const [custom, setCustom] = useState({ from: current.from, to: current.to });

  function go(next: Partial<typeof current>) {
    const merged = { ...current, ...next };
    const qs = new URLSearchParams();
    if (merged.range !== "7d") qs.set("range", merged.range);
    if (merged.range === "custom") {
      qs.set("from", merged.from);
      qs.set("to", merged.to);
    }
    if (merged.person) qs.set("person", merged.person);
    if (merged.kind) qs.set("kind", merged.kind);
    const query = qs.toString();
    router.push(query ? `${pathname}?${query}` : pathname);
  }

  return (
    <div className="mt-4 flex flex-wrap items-end gap-3">
      <div className="flex rounded-lg border bg-card p-0.5" role="group" aria-label="Date range">
        {RANGES.map((r) => (
          <button
            key={r.value}
            type="button"
            onClick={() => (r.value === "custom" ? go({ range: "custom", from: custom.from, to: custom.to }) : go({ range: r.value }))}
            className={cn(
              "rounded-md px-3 py-1 text-sm font-medium transition-colors",
              current.range === r.value ? "bg-accent text-accent-foreground" : "text-muted-foreground hover:text-foreground",
            )}
          >
            {r.label}
          </button>
        ))}
      </div>

      {current.range === "custom" && (
        <div className="flex items-end gap-2">
          <label className="text-xs text-muted-foreground">
            From
            <input
              type="date"
              className={cn(FIELD, "mt-0.5 block")}
              value={custom.from}
              onChange={(e) => setCustom((c) => ({ ...c, from: e.target.value }))}
            />
          </label>
          <label className="text-xs text-muted-foreground">
            To
            <input
              type="date"
              className={cn(FIELD, "mt-0.5 block")}
              value={custom.to}
              onChange={(e) => setCustom((c) => ({ ...c, to: e.target.value }))}
            />
          </label>
          <Button
            type="button"
            size="sm"
            disabled={!custom.from || !custom.to}
            onClick={() => go({ range: "custom", from: custom.from, to: custom.to })}
          >
            Apply
          </Button>
        </div>
      )}

      {people && people.length > 1 && (
        <label className="text-xs text-muted-foreground">
          Person
          <select className={cn(FIELD, "mt-0.5 block")} value={current.person} onChange={(e) => go({ person: e.target.value })}>
            <option value="">Everyone</option>
            {people.map((p) => (
              <option key={p.value} value={p.value}>
                {p.label}
              </option>
            ))}
          </select>
        </label>
      )}

      {kinds && (
        <label className="text-xs text-muted-foreground">
          Kind of work
          <select className={cn(FIELD, "mt-0.5 block")} value={current.kind} onChange={(e) => go({ kind: e.target.value })}>
            <option value="">All</option>
            {kinds.map((k) => (
              <option key={k.value} value={k.value}>
                {k.label}
              </option>
            ))}
          </select>
        </label>
      )}
    </div>
  );
}
