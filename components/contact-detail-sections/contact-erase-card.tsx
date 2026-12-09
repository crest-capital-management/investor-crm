"use client";

import { useState } from "react";
import { usePathname } from "next/navigation";
import { Loader2, ShieldX } from "lucide-react";

import { eraseContact } from "@/app/contacts/erase-actions";
import { useToast } from "@/components/toast-provider";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";

/**
 * Contact detail, super admins only: erase the contact for good, for a person
 * who asks to be forgotten (VAPT package 11). The name (or the phone, for a
 * contact without one) is typed to confirm, plus the password.
 */
export function ContactEraseCard({
  contactId,
  contactName,
  contactPhone,
}: {
  contactId: string;
  contactName: string;
  contactPhone: string;
}) {
  const pathname = usePathname();
  const { toast } = useToast();
  const [open, setOpen] = useState(false);
  const [typed, setTyped] = useState("");
  const [password, setPassword] = useState("");
  const [working, setWorking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const confirmWith = (contactName?.trim() || contactPhone?.trim() || "").replace(/\s+/g, " ");
  // Same rule as the server: spaces and capitals don't matter.
  const matches = typed.trim().replace(/\s+/g, " ").toLowerCase() === confirmWith.toLowerCase();

  function reset() {
    setTyped("");
    setPassword("");
    setError(null);
  }

  async function erase() {
    setWorking(true);
    setError(null);
    const result = await eraseContact(contactId, typed, password);
    setWorking(false);
    if ("error" in result) {
      setError(result.error);
      return;
    }
    if (result.counts.files === null) toast("Contact erased. Its stored files could not be removed; see the server log.", "error");
    else toast("Contact erased for good.");
    setOpen(false);
    // Back to the list this contact was opened from. A full load: the page being left shows a
    // contact that no longer exists, and router.push didn't leave it after the action.
    window.location.assign(pathname.startsWith("/investors") ? "/investors" : "/contacts");
  }

  return (
    <section className="rounded-lg border border-destructive/30 bg-background p-5">
      <h2 className="flex items-center gap-2 font-semibold">
        <ShieldX className="size-4 text-destructive" />
        Erase permanently
      </h2>
      <p className="mt-1 text-xs text-muted-foreground">
        For a person who asks to be forgotten. Removes the contact, chats, notes, follow-ups, portfolio updates and stored
        files. Can&apos;t be undone.
      </p>
      <Button type="button" variant="destructive" size="sm" className="mt-3" onClick={() => setOpen(true)}>
        Erase permanently…
      </Button>

      <Dialog
        open={open}
        onOpenChange={(next) => {
          if (working) return;
          if (!next) reset();
          setOpen(next);
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Erase {confirmWith} for good?</DialogTitle>
            <DialogDescription>
              Everything about this contact is removed now: details, WhatsApp chats, meeting notes, follow-ups, portfolio
              updates, group and broadcast entries, and stored files. The activity log keeps who did what, without the
              details. Copies in backups age out within 30 days. This can&apos;t be undone.
            </DialogDescription>
          </DialogHeader>

          <form
            className="space-y-3"
            onSubmit={(event) => {
              event.preventDefault();
              void erase();
            }}
          >
            <label className="block space-y-1 text-sm">
              <span>
                Type <strong>{confirmWith}</strong> to confirm
              </span>
              <Input value={typed} onChange={(event) => setTyped(event.target.value)} disabled={working} autoComplete="off" />
            </label>
            <label className="block space-y-1 text-sm">
              <span>Your password</span>
              <Input
                type="password"
                value={password}
                onChange={(event) => setPassword(event.target.value)}
                disabled={working}
                autoComplete="current-password"
              />
            </label>
            {error && <p className="text-sm text-destructive">{error}</p>}
            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                disabled={working}
                onClick={() => {
                  reset();
                  setOpen(false);
                }}
              >
                Cancel
              </Button>
              <Button
                type="submit"
                variant="destructive"
                disabled={working || !password || !matches}
              >
                {working && <Loader2 className="size-4 animate-spin" />}
                Erase for good
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </section>
  );
}
