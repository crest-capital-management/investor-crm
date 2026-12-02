"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { KeyRound, Loader2 } from "lucide-react";

import { getContactAccess, revokeAccess } from "@/app/users/access-actions";
import { useToast } from "@/components/toast-provider";
import { Button } from "@/components/ui/button";
import { GiveAccessDialog } from "@/components/users/give-access-dialog";
import type { ContactAccessEntry } from "@/lib/user-access";

/**
 * Contact detail, admins and super admins only: which users can see this
 * contact and why (admin-hierarchy-plan.md §6.2). A direct grant can be removed
 * here; one through a section, group or tag is changed on the user's Access page.
 */
export function ContactAccessCard({ contactId, contactName }: { contactId: string; contactName: string }) {
  const { toast } = useToast();
  const [entries, setEntries] = useState<ContactAccessEntry[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [removing, setRemoving] = useState<string | null>(null);
  const [giving, setGiving] = useState(false);
  // Bumped after a change, to load the list again.
  const [version, setVersion] = useState(0);
  const reload = () => setVersion((v) => v + 1);

  useEffect(() => {
    let cancelled = false;
    getContactAccess(contactId).then((result) => {
      if (cancelled) return;
      if ("error" in result) {
        setError(result.error);
        setEntries([]);
      } else {
        setError(null);
        setEntries(result.entries);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [contactId, version]);

  async function remove(grantId: string, who: string) {
    setRemoving(grantId);
    const result = await revokeAccess([grantId]);
    setRemoving(null);
    if ("error" in result) return toast(result.error, "error");
    toast(`${who} no longer has this contact directly`);
    reload();
  }

  return (
    <section className="rounded-lg border bg-background p-5">
      <div className="flex items-center justify-between gap-2">
        <h2 className="flex items-center gap-2 font-semibold">
          <KeyRound className="size-4 text-muted-foreground" />
          Access
        </h2>
        <Button type="button" variant="outline" size="sm" onClick={() => setGiving(true)}>
          Give access…
        </Button>
      </div>
      <p className="mt-1 text-xs text-muted-foreground">Admins see every contact. Users who can see this one:</p>

      {entries === null ? (
        <p className="mt-3 flex items-center gap-2 text-sm text-muted-foreground">
          <Loader2 className="size-4 animate-spin" />
          Loading…
        </p>
      ) : error ? (
        <p className="mt-3 text-sm text-destructive">{error}</p>
      ) : entries.length === 0 ? (
        <p className="mt-3 text-sm text-muted-foreground">No user can see it.</p>
      ) : (
        <ul className="mt-3 divide-y rounded-lg border">
          {entries.map(({ user, reasons }) => {
            const who = user.name || user.email;
            const direct = reasons.find((r) => r.grantId);
            return (
              <li key={user.id} className="flex items-start gap-3 px-3 py-2">
                <div className="min-w-0 flex-1">
                  <Link href={`/users/${user.id}/access`} className="text-sm font-medium underline-offset-2 hover:underline">
                    {who}
                  </Link>
                  <p className="text-xs text-muted-foreground">{reasons.map((r) => r.label).join(" · ")}</p>
                </div>
                {direct?.grantId && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    disabled={removing !== null}
                    onClick={() => remove(direct.grantId!, who)}
                    title={reasons.length > 1 ? "Removes only the direct access; they still see it for the other reasons." : undefined}
                  >
                    {removing === direct.grantId ? "Removing…" : "Remove"}
                  </Button>
                )}
              </li>
            );
          })}
        </ul>
      )}

      <GiveAccessDialog
        open={giving}
        onOpenChange={setGiving}
        type="contact"
        items={[contactId]}
        what={contactName}
        onDone={reload}
      />
    </section>
  );
}
