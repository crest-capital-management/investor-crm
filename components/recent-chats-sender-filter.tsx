"use client";

import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";

const ALL = "all";

/** "Sent by" filter for Recent chats (supervisors). Keeps the chosen tab in the address. */
export function RecentChatsSenderFilter({
  people,
  current,
}: {
  people: Array<{ value: string; label: string }>;
  current: string;
}) {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();

  function choose(value: string) {
    const next = new URLSearchParams(searchParams.toString());
    next.delete("page");
    if (value === ALL) next.delete("sender");
    else next.set("sender", value);
    const query = next.toString();
    router.push(query ? `${pathname}?${query}` : pathname);
  }

  return (
    <div className="flex flex-col gap-1 text-xs text-muted-foreground">
      Last sent by
      <Select
        value={current || ALL}
        items={{ [ALL]: "Anyone", ...Object.fromEntries(people.map((p) => [p.value, p.label])) }}
        onValueChange={(value) => choose(String(value))}
      >
        <SelectTrigger className="w-52" aria-label="Last sent by">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value={ALL}>Anyone</SelectItem>
          {people.map((p) => (
            <SelectItem key={p.value} value={p.value}>
              {p.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  );
}
