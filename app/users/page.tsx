// scope: admin-only: needs users.view (admins and super admins).
import type { Metadata } from "next";
import Link from "next/link";
import { KeyRound } from "lucide-react";
import { AddUserDialog } from "@/components/users/add-user-dialog";
import { UserActionsMenu } from "@/components/users/user-actions-menu";
import { VisibleContactsCount, VisibleCountsProvider } from "@/components/users/visible-counts";
import { requireRole } from "@/lib/auth";
import { dbAs } from "@/lib/db";
import { can, minRole } from "@/lib/permissions";
import { isRole, ROLE_LABELS, type Role } from "@/lib/roles";

export const metadata: Metadata = {
  title: "Users",
};

type UserRow = {
  id: string;
  email: string;
  name: string | null;
  role: string;
  status: "active" | "disabled";
  must_change_password: boolean;
  last_login_at: string | null;
  last_active_at: string | null;
  messages_7d: number;
  contact_grants: number;
  section_grants: number;
  group_grants: number;
  tag_grants: number;
};

function formatWhen(value: string | null): string {
  if (!value) return "Never";
  return new Date(value).toLocaleString("en-IN", {
    timeZone: "Asia/Kolkata",
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function grantSummary(row: UserRow): string {
  const parts = [
    [row.section_grants, "section"],
    [row.group_grants, "group"],
    [row.tag_grants, "tag"],
    [row.contact_grants, "contact"],
  ]
    .filter(([n]) => Number(n) > 0)
    .map(([n, word]) => `${n} ${word}${n === 1 ? "" : "s"}`);
  return parts.length ? parts.join(", ") : "Nothing given yet";
}

const ROLE_BADGE: Record<Role, string> = {
  super_admin: "bg-primary/10 text-primary",
  admin: "bg-sky-500/10 text-sky-700 dark:text-sky-300",
  user: "bg-muted text-muted-foreground",
};

/**
 * Users and access (admin hierarchy step 4; admin-hierarchy-plan.md §6.1).
 * Super admins add logins and change roles, passwords and status; admins see
 * the list (read-only) and give users access to contacts.
 */
export default async function UsersPage() {
  const { principal } = await requireRole(minRole("users.view"));
  const canManageUsers = can(principal.role, "users.manage");

  let rows: UserRow[];
  try {
    rows = await dbAs(principal).query<UserRow>(
      `select u.id, u.email, u.name, u.role, u.status, u.must_change_password, u.last_login_at,
              (select max(l.occurred_at) from public.activity_log l where l.actor_id = u.id) as last_active_at,
              (select count(*)::int from public.whatsapp_messages m
                where m.sent_by = u.id and m.direction = 'out' and m.created_at > now() - interval '7 days') as messages_7d,
              (select count(*)::int from public.user_access_grants g where g.user_id = u.id and g.contact_id is not null) as contact_grants,
              (select count(*)::int from public.user_access_grants g where g.user_id = u.id and g.section_id is not null) as section_grants,
              (select count(*)::int from public.user_access_grants g where g.user_id = u.id and g.group_id is not null) as group_grants,
              (select count(*)::int from public.user_access_grants g where g.user_id = u.id and g.tag_hash is not null) as tag_grants
         from public.crm_users u
        order by u.status, case u.role when 'super_admin' then 0 when 'admin' then 1 else 2 end, u.email`,
    );
  } catch (err) {
    console.error("[users] could not load:", err instanceof Error ? err.message : err);
    return (
      <div className="p-4 sm:p-6 lg:p-8">
        <h1 className="text-2xl font-semibold">Users</h1>
        <p className="mt-2 text-destructive">The users could not be loaded.</p>
      </div>
    );
  }

  return (
    <div className="flex min-h-0 flex-col p-4 sm:p-6 lg:p-8">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-2xl font-semibold">Users</h1>
          <p className="mt-1 text-sm text-muted-foreground">
            {canManageUsers
              ? "Who can sign in, their role, and which contacts each user can see."
              : "Who can sign in. Use Access to choose which contacts a user can see."}
          </p>
        </div>
        {canManageUsers && <AddUserDialog />}
      </div>

      <div className="mt-6 overflow-x-auto rounded-xl border bg-card">
        <table className="w-full min-w-[900px] text-sm">
          <thead className="border-b bg-muted/40 text-left text-xs text-muted-foreground">
            <tr>
              <th className="px-3 py-2 font-medium">Person</th>
              <th className="px-3 py-2 font-medium">Role</th>
              <th className="px-3 py-2 font-medium">Last sign-in</th>
              <th className="px-3 py-2 font-medium">Last active</th>
              <th className="px-3 py-2 font-medium" title="WhatsApp messages they sent in the last 7 days">
                Sent (7 days)
              </th>
              <th className="px-3 py-2 font-medium">Can see</th>
              <th className="px-3 py-2 font-medium">
                <span className="sr-only">Actions</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {/* The contact counts load after the page shows (Sharath's review, PR #39): the list never waits for them. */}
            <VisibleCountsProvider
              userIds={rows.filter((row) => row.role === "user" && row.status === "active").map((row) => row.id)}
            >
            {rows.map((row) => {
              const role = isRole(row.role) ? row.role : "user";
              const isMe = row.id === principal.id;
              const disabled = row.status === "disabled";
              return (
                <tr key={row.id} className={`border-b last:border-b-0 align-top ${disabled ? "opacity-60" : ""}`}>
                  <td className="px-3 py-2.5">
                    <p className="font-medium">
                      {row.name || row.email}
                      {isMe && <span className="ml-2 text-xs font-normal text-muted-foreground">(you)</span>}
                    </p>
                    {row.name && <p className="text-xs text-muted-foreground">{row.email}</p>}
                    <div className="mt-1 flex flex-wrap gap-1.5">
                      {disabled && (
                        <span className="rounded-full bg-destructive/10 px-2 py-0.5 text-xs font-medium text-destructive">
                          Switched off
                        </span>
                      )}
                      {!disabled && row.must_change_password && (
                        <span
                          className="inline-flex items-center gap-1 rounded-full bg-amber-500/10 px-2 py-0.5 text-xs font-medium text-amber-700 dark:text-amber-300"
                          title="They signed in with a temporary password, or haven't yet; they must choose their own."
                        >
                          <KeyRound className="size-3" />
                          Temporary password
                        </span>
                      )}
                    </div>
                  </td>
                  <td className="px-3 py-2.5">
                    <span className={`rounded-full px-2 py-0.5 text-xs font-medium ${ROLE_BADGE[role]}`}>
                      {ROLE_LABELS[role]}
                    </span>
                  </td>
                  <td className="whitespace-nowrap px-3 py-2.5 text-muted-foreground">{formatWhen(row.last_login_at)}</td>
                  <td className="whitespace-nowrap px-3 py-2.5 text-muted-foreground">{formatWhen(row.last_active_at)}</td>
                  <td className="px-3 py-2.5 text-muted-foreground">{row.messages_7d}</td>
                  <td className="px-3 py-2.5">
                    {role !== "user" ? (
                      <span className="text-muted-foreground">Every contact</span>
                    ) : disabled ? (
                      <span className="text-muted-foreground">—</span>
                    ) : (
                      <>
                        <Link href={`/users/${row.id}/access`} className="font-medium underline underline-offset-2">
                          <VisibleContactsCount userId={row.id} />
                        </Link>
                        <p className="text-xs text-muted-foreground">{grantSummary(row)}</p>
                      </>
                    )}
                  </td>
                  <td className="px-3 py-2.5 text-right">
                    <UserActionsMenu
                      user={{ id: row.id, label: row.name || row.email, role, active: !disabled }}
                      canManageUsers={canManageUsers && !isMe}
                      canManageAccess={role === "user" && !disabled}
                    />
                  </td>
                </tr>
              );
            })}
            </VisibleCountsProvider>
          </tbody>
        </table>
      </div>
      {canManageUsers && (
        <p className="mt-3 text-xs text-muted-foreground">
          You can&apos;t change your own role or switch yourself off here; change your password on My Profile. There is
          always at least one active super admin.
        </p>
      )}
    </div>
  );
}
