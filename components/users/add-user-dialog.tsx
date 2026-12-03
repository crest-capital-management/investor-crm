"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Copy, Loader2, UserPlus } from "lucide-react";

import { createUser } from "@/app/users/actions";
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
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { makeTemporaryPassword } from "@/components/users/temporary-password";
import { newPasswordProblem } from "@/lib/password-rules";
import { ROLE_LABELS, ROLES, type Role } from "@/lib/roles";

const ROLE_HELP: Record<Role, string> = {
  user: "Sees only the contacts you give them. No delete, export, broadcasts or settings.",
  admin: "Sees and works every contact; broadcasts, templates, groups and sections; gives users access.",
  super_admin: "Everything, including logins, settings, backups and the security log.",
};

/** Users page: add a login with a temporary password (super admins). */
export function AddUserDialog() {
  const router = useRouter();
  const { toast } = useToast();
  const [open, setOpen] = useState(false);
  const [email, setEmail] = useState("");
  const [name, setName] = useState("");
  const [role, setRole] = useState<Role>("user");
  const [password, setPassword] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [created, setCreated] = useState<{ email: string; password: string } | null>(null);

  function reset() {
    setEmail("");
    setName("");
    setRole("user");
    setPassword(makeTemporaryPassword());
    setError(null);
    setCreated(null);
  }

  function handleOpenChange(value: boolean) {
    if (saving) return;
    if (value) reset();
    setOpen(value);
  }

  async function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    const problem = newPasswordProblem(password);
    if (problem) return setError(problem);
    setSaving(true);
    const result = await createUser({ email, name, role, password });
    setSaving(false);
    if ("error" in result) return setError(result.error);
    setCreated({ email: email.trim().toLowerCase(), password });
    router.refresh();
  }

  async function copyDetails() {
    if (!created) return;
    try {
      await navigator.clipboard.writeText(`${window.location.origin}/login\nEmail: ${created.email}\nTemporary password: ${created.password}`);
      toast("Sign-in details copied");
    } catch {
      toast("Could not copy. Please select and copy the text.", "error");
    }
  }

  return (
    <>
      <Button type="button" className="w-fit" onClick={() => handleOpenChange(true)}>
        <UserPlus className="size-4" />
        Add user
      </Button>

      <Dialog open={open} onOpenChange={handleOpenChange}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{created ? "Login added" : "Add user"}</DialogTitle>
            <DialogDescription>
              {created
                ? "Give them these details yourself (for example in person or by phone). They also get a code by email each time they sign in, and must choose their own password the first time."
                : "They sign in with this email, the temporary password and a code sent to the email. Then they choose their own password."}
            </DialogDescription>
          </DialogHeader>

          {created ? (
            <div className="space-y-2 rounded-md border bg-muted/30 p-3 text-sm">
              <p>
                <span className="text-muted-foreground">Email:</span> {created.email}
              </p>
              <p>
                <span className="text-muted-foreground">Temporary password:</span>{" "}
                <span className="font-mono">{created.password}</span>
              </p>
              <p className="text-xs text-muted-foreground">This password is not shown again.</p>
            </div>
          ) : (
            <form id="add-user-form" onSubmit={handleSubmit} className="space-y-3">
              <div className="space-y-1.5">
                <label htmlFor="new-user-email" className="text-sm">
                  Email
                </label>
                <Input
                  id="new-user-email"
                  type="email"
                  autoComplete="off"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  disabled={saving}
                  required
                />
              </div>
              <div className="space-y-1.5">
                <label htmlFor="new-user-name" className="text-sm">
                  Name <span className="text-muted-foreground">(optional)</span>
                </label>
                <Input
                  id="new-user-name"
                  autoComplete="off"
                  value={name}
                  maxLength={100}
                  onChange={(e) => setName(e.target.value)}
                  disabled={saving}
                />
              </div>
              <div className="space-y-1.5">
                <span className="text-sm">Role</span>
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
                <p className="text-xs text-muted-foreground">{ROLE_HELP[role]}</p>
              </div>
              <div className="space-y-1.5">
                <label htmlFor="new-user-password" className="text-sm">
                  Temporary password
                </label>
                <div className="flex gap-2">
                  <Input
                    id="new-user-password"
                    autoComplete="off"
                    className="font-mono"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    disabled={saving}
                    required
                  />
                  <Button type="button" variant="outline" onClick={() => setPassword(makeTemporaryPassword())} disabled={saving}>
                    New one
                  </Button>
                </div>
                <p className="text-xs text-muted-foreground">At least 12 characters. Made for you; you can type your own.</p>
              </div>
              {error && (
                <p role="alert" className="rounded-md border border-destructive/20 bg-destructive/10 p-3 text-sm text-destructive">
                  {error}
                </p>
              )}
            </form>
          )}

          <DialogFooter>
            {created ? (
              <>
                <Button type="button" variant="outline" onClick={copyDetails}>
                  <Copy className="size-4" />
                  Copy details
                </Button>
                <DialogClose render={<Button />}>Done</DialogClose>
              </>
            ) : (
              <>
                <DialogClose render={<Button variant="outline" disabled={saving} />}>Cancel</DialogClose>
                <Button type="submit" form="add-user-form" disabled={saving || !email.trim() || !password}>
                  {saving && <Loader2 className="size-4 animate-spin" />}
                  {saving ? "Adding…" : "Add user"}
                </Button>
              </>
            )}
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
