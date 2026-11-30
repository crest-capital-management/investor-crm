"use client";

import Link from "next/link";
import { useState } from "react";
import { CalendarIcon } from "lucide-react";
import { parseISODate, toISODateString } from "@/components/date-saved-picker";
import { Button } from "@/components/ui/button";
import { Calendar } from "@/components/ui/calendar";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";

/** "Everything" in a filter; the page treats any value it doesn't know as no filter. */
const ALL = "all";

type Option = { value: string; label: string };

export function SecurityLogFilters({
  groups,
  people,
  current,
}: {
  /** Event groups, each with its events. */
  groups: Array<{ value: string; label: string; actions: Option[] }>;
  people: Option[];
  current: { event: string; person: string; outcome: string; from: string; to: string };
}) {
  const eventItems: Record<string, string> = { [ALL]: "All events" };
  for (const group of groups) {
    eventItems[group.value] = `All: ${group.label.toLowerCase()}`;
    for (const action of group.actions) eventItems[action.value] = action.label;
  }
  const personItems: Record<string, string> = { [ALL]: "Everyone" };
  for (const person of people) personItems[person.value] = person.label;
  const outcomeItems: Record<string, string> = { [ALL]: "Any", success: "Done", failed: "Failed", denied: "Refused" };

  const filtered = Boolean(current.event || current.person || current.outcome || current.from || current.to);
  const labelClass = "flex flex-col gap-1 text-xs text-muted-foreground";

  return (
    <form method="get" className="mt-4 flex flex-wrap items-end gap-3 rounded-xl border bg-card p-4">
      <div className={labelClass}>
        Event
        <Select name="event" defaultValue={current.event || ALL} items={eventItems}>
          <SelectTrigger className="w-56" aria-label="Event">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={ALL}>All events</SelectItem>
            {groups.map((group) => (
              <SelectGroup key={group.value}>
                <SelectLabel>{group.label}</SelectLabel>
                <SelectItem value={group.value}>All: {group.label.toLowerCase()}</SelectItem>
                {group.actions.map((action) => (
                  <SelectItem key={action.value} value={action.value}>
                    {action.label}
                  </SelectItem>
                ))}
              </SelectGroup>
            ))}
          </SelectContent>
        </Select>
      </div>

      <div className={labelClass}>
        Person
        <Select name="person" defaultValue={current.person || ALL} items={personItems}>
          <SelectTrigger className="w-56" aria-label="Person">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={ALL}>Everyone</SelectItem>
            {people.map((person) => (
              <SelectItem key={person.value} value={person.value}>
                {person.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>

      <div className={labelClass}>
        Result
        <Select name="outcome" defaultValue={current.outcome || ALL} items={outcomeItems}>
          <SelectTrigger className="w-32" aria-label="Result">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {Object.entries(outcomeItems).map(([value, label]) => (
              <SelectItem key={value} value={value}>
                {label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>

      <div className={labelClass}>
        From
        <DateFilter name="from" initial={current.from} label="From date" />
      </div>
      <div className={labelClass}>
        To
        <DateFilter name="to" initial={current.to} label="To date" />
      </div>

      <Button type="submit">Show</Button>
      {filtered && (
        <Button variant="ghost" nativeButton={false} render={<Link href="/security-log" />}>
          Clear
        </Button>
      )}
    </form>
  );
}

/**
 * A date for the filter form, picked with the app's own calendar (follows the
 * light/dark theme). Sent with the form as YYYY-MM-DD; clicking the chosen day
 * again clears it.
 */
function DateFilter({ name, initial, label }: { name: string; initial: string; label: string }) {
  const [date, setDate] = useState<Date | undefined>(() => parseISODate(initial));
  const [open, setOpen] = useState(false);
  return (
    <>
      <input type="hidden" name={name} value={date ? toISODateString(date) : ""} />
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger
          render={<Button type="button" variant="outline" className="h-8 w-40 justify-start gap-2 font-normal" />}
          aria-label={label}
        >
          <CalendarIcon className="size-4" />
          {date ? (
            date.toLocaleDateString("en-GB", { day: "2-digit", month: "short", year: "numeric" })
          ) : (
            <span className="text-muted-foreground">Any date</span>
          )}
        </PopoverTrigger>
        <PopoverContent className="w-auto p-0" align="start">
          <Calendar
            mode="single"
            selected={date}
            onSelect={(next) => {
              setDate(next);
              setOpen(false);
            }}
            disabled={{ after: new Date() }}
          />
        </PopoverContent>
      </Popover>
    </>
  );
}
