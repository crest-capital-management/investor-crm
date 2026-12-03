"use client";

import { createContext, useContext, useEffect, useState, type ReactNode } from "react";

import { getVisibleContactCounts } from "@/app/users/access-actions";

/** null while loading; "failed" when the counts couldn't be loaded. */
type Counts = Record<string, number> | "failed" | null;

const CountsContext = createContext<Counts>(null);

/**
 * Loads how many contacts each user can see once, after the Users page has
 * shown (one request for all of them), so the list itself never waits for
 * these counts.
 */
export function VisibleCountsProvider({ userIds, children }: { userIds: string[]; children: ReactNode }) {
  const [counts, setCounts] = useState<Counts>(null);
  // A string, so a new array with the same users doesn't load again.
  const key = userIds.join(",");

  useEffect(() => {
    const ids = key ? key.split(",") : [];
    if (ids.length === 0) return;
    let cancelled = false;
    getVisibleContactCounts(ids)
      .then((result) => {
        if (!cancelled) setCounts("error" in result ? "failed" : result.counts);
      })
      .catch(() => {
        if (!cancelled) setCounts("failed");
      });
    return () => {
      cancelled = true;
    };
  }, [key]);

  return <CountsContext.Provider value={counts}>{children}</CountsContext.Provider>;
}

/** "1,234 contacts", "Counting…" while loading, or "Open to see" if counting failed. */
export function VisibleContactsCount({ userId }: { userId: string }) {
  const counts = useContext(CountsContext);
  if (counts === null) return <span className="text-muted-foreground">Counting…</span>;
  const n = counts === "failed" ? undefined : counts[userId];
  if (n === undefined) return <>Open to see</>;
  return (
    <>
      {n.toLocaleString("en-IN")} contact{n === 1 ? "" : "s"}
    </>
  );
}
