"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Copy, Loader2 } from "lucide-react";

import { changeUserRole, resetUserPassword, setUserActive, signOutEverywhere } from "@/app/users/actions";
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
import { DropdownMenu, DropdownMenuContent, DropdownMenuIconTrigger, DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { makeTemporaryPassword } from "@/components/users/temporary-password";
import { newPasswordProblem } from "@/lib/password-rules";
import { ROLE_LABELS, ROLES, type Role } from "@/lib/roles";

type Dialogs = "role" | "password" | "signout" | "status" | null;

/** The "…" menu on a row of the Users page. */
export function UserActionsMenu({
  user,
  canManageUsers,
  canManageAccess,
}: {
  user: { id: string; label: string; role: Role; active: boolean };
  /** Super admin, and not their own row. */
  canManageUsers: boolean;
  /** The row is an active user (admins and super admins see everything, so need no access). */
  canManageAccess: boolean;
}) {
  const router = useRouter();
  const { toast } = useToast();
  const [dialog, setDialog] = useState<Dialogs>(null);
  const [role, setRole] = useState<Role>(user.role);
  const [password, setPassword] = useState("");
  const [passwordSet, setPasswordSet] = useState(false);
  const [working, setWorking] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!canManageUsers && !canManageAccess) return null;

  function open(which: Dialogs) {
    setError(null);
    setRole(user.role);
    setPassword(makeTemporaryPassword());
    setPasswordSet(false);
    setDialog(which);
  }

  function close(value: boolean) {
    if (working || value) return;
    setDialog(null);
  }

  async function run(action: () => Promise<{ success: true } | { error: string }>, done: string, keepOpen = false) {
    setError(null);
    setWorking(true);
    const result = await action();
    setWorking(false);
    if ("error" in result) return setError(result.error);
    toast(done);
    if (!keepOpen) setDialog(null);
    router.refresh();
  }

  async function copyPassword() {
    try {
      await navigator.clipboard.writeText(password);
      toast("Password copied");
    } catch {
      toast("Could not copy. Please select and copy it.", "error");
    }
  }

  const errorBox = error && (
    <p role="alert" className="rounded-md border border-destructive/20 bg-destructive/10 p-3 text-sm text-destructive">
      {error}
    </p>
  );
  const cancel = <DialogClose render={<Button variant="outline" disabled={working} />}>Cancel</DialogClose>;
  const spinner = working && <Loader2 className="size-4 animate-spin" />;

  return (
    <>
      <DropdownMenu>
        <DropdownMenuIconTrigger label={`Actions for ${user.label}`} />
        <DropdownMenuContent>
          {canManageAccess && (
            <DropdownMenuItem render={<Link href={`/users/${user.id}/access`} />}>Access (what they can see)</DropdownMenuItem>
          )}
          {canManageUsers && (
            <>
              <DropdownMenuItem onClick={() => open("role")}>Change role…</DropdownMenuItem>
              <DropdownMenuItem onClick={() => open("password")}>Reset password…</DropdownMenuItem>
              {user.active && <DropdownMenuItem onClick={() => open("signout")}>Sign out everywhere…</DropdownMenuItem>}
              <DropdownMenuItem
                onClick={() => open("status")}
                className={user.active ? "text-destructive" : undefined}
              >
                {user.active ? "Switch off login…" : "Switch login back on…"}
              </DropdownMenuItem>
            </>
          )}
        </DropdownMenuContent>
      </DropdownMenu>

      <Dialog open={dialog === "role"} onOpenChange={close}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Change role: {user.label}</DialogTitle>
            <DialogDescription>
              Takes effect within seconds, without signing in again. Admins and super admins see every contact, so a
              user&apos;s access list is removed when they become one.
            </DialogDescription>
          </DialogHeader>
          <Select
            items={Object.fromEntries(ROLES.map((r) => [r, ROLE_LABELS[r]]))}
            value={role}
            onValueChange={(value) => value && setRole(value as Role)}
          >
            <SelectTrigger className="w-full" aria-label="Role">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {[...ROLES].reverse().map((r) => (
                <SelectItem key={r} value={r}>
                  {ROLE_LABELS[r]}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          {errorBox}
          <DialogFooter>
            {cancel}
            <Button
              type="button"
              disabled={working || role === user.role}
              onClick={() => run(() => changeUserRole(user.id, role), `${user.label} is now ${ROLE_LABELS[role]}`)}
            >
              {spinner}
              Change role
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={dialog === "password"} onOpenChange={close}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Reset password: {user.label}</DialogTitle>
            <DialogDescription>
              {passwordSet
                ? "Give them this temporary password yourself. They must choose their own after signing in."
                : "Their open sessions end. They sign in with this temporary password (and the emailed code), then choose their own."}
            </DialogDescription>
          </DialogHeader>
          <div className="flex gap-2">
            <Input
              aria-label="Temporary password"
              autoComplete="off"
              className="font-mono"
              value={password}
              readOnly={passwordSet}
              onChange={(e) => setPassword(e.target.value)}
              disabled={working}
            />
            {passwordSet ? (
              <Button type="button" variant="outline" onClick={copyPassword}>
                <Copy className="size-4" />
                Copy
              </Button>
            ) : (
              <Button type="button" variant="outline" onClick={() => setPassword(makeTemporaryPassword())} disabled={working}>
                New one
              </Button>
            )}
          </div>
          {errorBox}
          <DialogFooter>
            {passwordSet ? (
              <DialogClose render={<Button />}>Done</DialogClose>
            ) : (
              <>
                {cancel}
                <Button
                  type="button"
                  disabled={working || !password}
                  onClick={() => {
                    const problem = newPasswordProblem(password);
                    if (problem) return setError(problem);
                    void run(async () => {
                      const result = await resetUserPassword(user.id, password);
                      if ("success" in result) setPasswordSet(true);
                      return result;
                    }, "Password reset", true);
                  }}
                >
                  {spinner}
                  Reset password
                </Button>
              </>
            )}
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={dialog === "signout"} onOpenChange={close}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Sign {user.label} out everywhere?</DialogTitle>
            <DialogDescription>
              Every device they are signed in on is signed out within seconds (for example a lost phone). Their password
              stays the same.
            </DialogDescription>
          </DialogHeader>
          {errorBox}
          <DialogFooter>
            {cancel}
            <Button type="button" disabled={working} onClick={() => run(() => signOutEverywhere(user.id), `${user.label} signed out everywhere`)}>
              {spinner}
              Sign out everywhere
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={dialog === "status"} onOpenChange={close}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{user.active ? `Switch off ${user.label}?` : `Switch ${user.label} back on?`}</DialogTitle>
            <DialogDescription>
              {user.active
                ? "They are signed out within seconds and can't sign in. The contacts they were given are taken away (give them again if you switch the login back on). Everything they did keeps their name."
                : "They can sign in again with their current password. Give them access to contacts again if they are a user."}
            </DialogDescription>
          </DialogHeader>
          {errorBox}
          <DialogFooter>
            {cancel}
            <Button
              type="button"
              variant={user.active ? "destructive" : "default"}
              disabled={working}
              onClick={() =>
                run(
                  () => setUserActive(user.id, !user.active),
                  user.active ? `${user.label} switched off` : `${user.label} switched back on`,
                )
              }
            >
              {spinner}
              {user.active ? "Switch off" : "Switch on"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
