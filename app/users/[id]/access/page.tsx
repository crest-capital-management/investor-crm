// scope: admin-only: needs access.manage (admins and super admins).
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft } from "lucide-react";
import { UserAccessManager } from "@/components/users/user-access-manager";
import { requireRole } from "@/lib/auth";
import { dbSystem } from "@/lib/db";
import { minRole } from "@/lib/permissions";
import { isRole, ROLE_LABELS } from "@/lib/roles";
import { TAG_OPTIONS } from "@/lib/tags";
import { loadUserGrants, loadVisibleContacts } from "@/lib/user-access";
import { isUuid } from "@/lib/validate";

export const metadata: Metadata = {
  title: "User access",
};

/**
 * One user's access (admin hierarchy step 4; admin-hierarchy-plan.md §6.1):
 * what they were given (sections, groups, tags, single contacts), the contacts
 * that adds up to and why, and copying another user's access.
 */
export default async function UserAccessPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  await requireRole(minRole("access.manage"));
  if (!isUuid(id)) notFound();

  const user = await dbSystem.maybeOne<{ id: string; email: string; name: string | null; role: string; status: string }>(
    "select id, email, name, role, status from public.crm_users where id = $1",
    [id],
  );
  if (!user) notFound();
  const label = user.name || user.email;

  const header = (
    <>
      <Link href="/users" className="inline-flex w-fit items-center gap-1 text-sm text-muted-foreground hover:text-foreground">
        <ArrowLeft className="h-4 w-4" />
        Users
      </Link>
      <h1 className="mt-2 text-2xl font-semibold">Access: {label}</h1>
    </>
  );

  if (user.role !== "user" || user.status !== "active") {
    return (
      <div className="flex min-h-0 flex-col p-4 sm:p-6 lg:p-8">
        {header}
        <p className="mt-2 text-sm text-muted-foreground">
          {user.status !== "active"
            ? "This login is switched off, so it can't be given access. Switch it back on first (super admins, on the Users page)."
            : `${isRole(user.role) ? ROLE_LABELS[user.role] : "This role"}s see every contact, so there is nothing to give.`}
        </p>
      </div>
    );
  }

  let data;
  try {
    const [grants, visible, sections, groups, otherUsers] = await Promise.all([
      loadUserGrants(id),
      loadVisibleContacts(id),
      dbSystem.query<{ id: string; name: string }>("select id, name from public.contact_sections order by sort_order, lower(name)"),
      dbSystem.query<{ id: string; name: string }>("select id, name from public.groups where deleted_at is null order by lower(name)"),
      dbSystem.query<{ id: string; name: string | null; email: string }>(
        `select u.id, u.name, u.email from public.crm_users u
          where u.role = 'user' and u.id <> $1
            and exists (select 1 from public.user_access_grants g where g.user_id = u.id)
          order by u.email`,
        [id],
      ),
    ]);
    data = { grants, visible, sections, groups, otherUsers };
  } catch (err) {
    console.error("[access] could not load:", err instanceof Error ? err.message : err);
    return (
      <div className="flex min-h-0 flex-col p-4 sm:p-6 lg:p-8">
        {header}
        <p className="mt-2 text-destructive">This user&apos;s access could not be loaded.</p>
      </div>
    );
  }

  return (
    <div className="flex min-h-0 flex-col p-4 sm:p-6 lg:p-8">
      {header}
      <p className="mt-1 text-sm text-muted-foreground">
        {user.name ? `${user.email} · ` : ""}They see the contacts they added, plus everything given here. Sections,
        groups and tags are live: a contact moved into a given section, added to a given group or tagged with a given
        tag shows up for them straight away.
      </p>
      <UserAccessManager
        user={{ id, label }}
        grants={data.grants}
        visible={data.visible}
        sections={data.sections}
        groups={data.groups}
        tags={TAG_OPTIONS}
        otherUsers={data.otherUsers.map((u) => ({ id: u.id, label: u.name ? `${u.name} (${u.email})` : u.email }))}
      />
    </div>
  );
}
