"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { Loader2 } from "lucide-react";

import { grantAccess, listAccessUsers, type GrantType } from "@/app/users/access-actions";
import { useToast } from "@/components/toast-provider";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import type { AccessUser } from "@/lib/user-access";

/**
 * Gives one or more users access to the chosen contacts, or to a whole section
 * or group (admin-hierarchy-plan.md §6.2). Admins and super admins only.
 */
export function GiveAccessDialog({
  open,
  onOpenChange,
  type,
  items,
  what,
  onDone,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  type: GrantType;
  /** Contact, section or group ids (tag names for tags). */
  items: string[];
  /** What is being given, in words: "12 contacts", "the Nixon section". */
  what: string;
  onDone?: () => void;
}) {
  const { toast } = useToast();
  const [users, setUsers] = useState<AccessUser[] | null>(null);
  const [chosen, setChosen] = useState<Set<string>>(new Set());
  const [working, setWorking] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // The list is loaded again each time the dialog opens (a user may have been added meanwhile).
  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    listAccessUsers().then((result) => {
      if (cancelled) return;
      if ("error" in result) {
        setError(result.error);
        setUsers([]);
      } else setUsers(result.users);
    });
    return () => {
      cancelled = true;
    };
  }, [open]);

  async function handleGive() {
    setError(null);
    setWorking(true);
    const result = await grantAccess([...chosen], type, items);
    setWorking(false);
    if ("error" in result) return setError(result.error);
    toast(`Access given to ${chosen.size} user${chosen.size === 1 ? "" : "s"}`);
    setChosen(new Set());
    onOpenChange(false);
    onDone?.();
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (working) return;
        if (!next) {
          setChosen(new Set());
          setError(null);
        }
        onOpenChange(next);
      }}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Give access to {what}</DialogTitle>
          <DialogDescription>
            {type === "section" || type === "group"
              ? "The users see every contact in it, including contacts added to it later."
              : "The users can see and work these contacts. What they already have stays."}{" "}
            Admins see every contact already, so only users are listed.
          </DialogDescription>
        </DialogHeader>

        {users === null ? (
          <p className="flex items-center gap-2 text-sm text-muted-foreground">
            <Loader2 className="size-4 animate-spin" />
            Loading users…
          </p>
        ) : users.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            There are no users yet (logins with the User role).{" "}
            <Link href="/users" className="underline underline-offset-2">
              Users page
            </Link>
          </p>
        ) : (
          <div className="max-h-72 space-y-1 overflow-auto rounded-lg border p-1">
            {users.map((user) => (
              <label key={user.id} className="flex cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-sm hover:bg-muted/50">
                <input
                  type="checkbox"
                  className="size-4 accent-primary"
                  checked={chosen.has(user.id)}
                  disabled={working}
                  onChange={() =>
                    setChosen((current) => {
                      const next = new Set(current);
                      if (next.has(user.id)) next.delete(user.id);
                      else next.add(user.id);
                      return next;
                    })
                  }
                />
                <span className="min-w-0 truncate">
                  {user.name || user.email}
                  {user.name && <span className="ml-1.5 text-xs text-muted-foreground">{user.email}</span>}
                </span>
              </label>
            ))}
          </div>
        )}

        {error && (
          <p role="alert" className="rounded-md border border-destructive/20 bg-destructive/10 p-3 text-sm text-destructive">
            {error}
          </p>
        )}

        <DialogFooter>
          <DialogClose render={<Button variant="outline" disabled={working} />}>Cancel</DialogClose>
          <Button type="button" onClick={handleGive} disabled={working || chosen.size === 0 || items.length === 0}>
            {working && <Loader2 className="size-4 animate-spin" />}
            {working ? "Giving…" : "Give access"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
