"use client";

import { usePathname, useRouter } from "next/navigation";
import { useState } from "react";
import { CalendarIcon } from "lucide-react";
import { parseISODate, toISODateString } from "@/components/date-saved-picker";
import { Button } from "@/components/ui/button";
import { Calendar } from "@/components/ui/calendar";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { cn } from "@/lib/utils";

/** "Everyone" / "All" in a dropdown; the page treats it as no filter. */
const ALL = "all";

const RANGES = [
  { value: "today", label: "Today" },
  { value: "7d", label: "7 days" },
  { value: "30d", label: "30 days" },
  { value: "custom", label: "Custom" },
] as const;

type Option = { value: string; label: string };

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
          <div className="flex flex-col gap-1 text-xs text-muted-foreground">
            From
            <DatePick value={custom.from} label="From date" onChange={(from) => setCustom((c) => ({ ...c, from }))} />
          </div>
          <div className="flex flex-col gap-1 text-xs text-muted-foreground">
            To
            <DatePick value={custom.to} label="To date" onChange={(to) => setCustom((c) => ({ ...c, to }))} />
          </div>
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
        <div className="flex flex-col gap-1 text-xs text-muted-foreground">
          Person
          <Select
            value={current.person || ALL}
            items={{ [ALL]: "Everyone", ...Object.fromEntries(people.map((p) => [p.value, p.label])) }}
            onValueChange={(value) => go({ person: value === ALL ? "" : String(value) })}
          >
            <SelectTrigger className="w-52" aria-label="Person">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={ALL}>Everyone</SelectItem>
              {people.map((p) => (
                <SelectItem key={p.value} value={p.value}>
                  {p.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      )}

      {kinds && (
        <div className="flex flex-col gap-1 text-xs text-muted-foreground">
          Kind of work
          <Select
            value={current.kind || ALL}
            items={{ [ALL]: "All", ...Object.fromEntries(kinds.map((k) => [k.value, k.label])) }}
            onValueChange={(value) => go({ kind: value === ALL ? "" : String(value) })}
          >
            <SelectTrigger className="w-48" aria-label="Kind of work">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={ALL}>All</SelectItem>
              {kinds.map((k) => (
                <SelectItem key={k.value} value={k.value}>
                  {k.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      )}
    </div>
  );
}

/** A date picked with the app's own calendar (follows the light/dark theme), as YYYY-MM-DD. */
function DatePick({ value, label, onChange }: { value: string; label: string; onChange: (value: string) => void }) {
  const [open, setOpen] = useState(false);
  const date = parseISODate(value);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        render={<Button type="button" variant="outline" className="h-8 w-40 justify-start gap-2 font-normal" />}
        aria-label={label}
      >
        <CalendarIcon className="size-4" />
        {date ? (
          date.toLocaleDateString("en-GB", { day: "2-digit", month: "short", year: "numeric" })
        ) : (
          <span className="text-muted-foreground">Pick a date</span>
        )}
      </PopoverTrigger>
      <PopoverContent className="w-auto p-0" align="start">
        <Calendar
          mode="single"
          selected={date}
          onSelect={(next) => {
            if (next) onChange(toISODateString(next));
            setOpen(false);
          }}
          disabled={{ after: new Date() }}
        />
      </PopoverContent>
    </Popover>
  );
}
