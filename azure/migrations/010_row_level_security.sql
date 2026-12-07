-- Row-level security (admin hierarchy step 7; admin-hierarchy-plan.md Layer 4).
--
-- Adds a database login for the app, crm_app, and policies that make the DATABASE
-- itself refuse contact rows a user was not given, even if a query forgets its
-- filter (lib/access.ts). The policies apply only to crm_app: the login that owns
-- the tables (the one migrations are run with) is not affected, so applying this
-- file changes nothing until the app is switched to crm_app (see GO_LIVE.md).
--
-- Who is asking is set by the app inside each transaction (lib/db.ts):
--   app.user_id  the signed-in person's id
--   app.role     super_admin | admin | user, or 'system' for code with no person
--                (WhatsApp webhook, scheduled jobs, login lookups, backups)
-- Nothing set means no rows: a query that forgot to say who is asking fails closed.
--
-- After applying it, someone with admin rights on the server sets crm_app's
-- password:  alter role crm_app with password '...';   (never put it in a file)
-- Safe to run twice.

begin;

-- 1. The login. No superuser, no BYPASSRLS, owns nothing.
do $$
begin
  if not exists (select 1 from pg_roles where rolname = 'crm_app') then
    create role crm_app login nosuperuser nocreatedb nocreaterole nobypassrls;
  end if;
  execute format('grant connect on database %I to crm_app', current_database());
end
$$;

grant usage on schema public to crm_app;
grant select, insert, update, delete on all tables in schema public to crm_app;
grant usage, select on all sequences in schema public to crm_app;
grant execute on all functions in schema public to crm_app;

-- Tables and functions added later by migrations are usable by crm_app too.
do $$
begin
  execute format('alter default privileges for role %I in schema public grant select, insert, update, delete on tables to crm_app', current_user);
  execute format('alter default privileges for role %I in schema public grant usage, select on sequences to crm_app', current_user);
  execute format('alter default privileges for role %I in schema public grant execute on functions to crm_app', current_user);
end
$$;

-- The activity log is append-only (plan §8): the app can add and read, never change or erase.
revoke update, delete, truncate on public.activity_log from crm_app;

-- 2. Who is asking.
create or replace function public.app_user() returns uuid
language sql stable as $$
  select nullif(current_setting('app.user_id', true), '')::uuid
$$;

create or replace function public.app_role() returns text
language sql stable as $$
  select coalesce(current_setting('app.role', true), '')
$$;

create or replace function public.app_sees_all() returns boolean
language sql stable as $$
  select coalesce(current_setting('app.role', true), '') in ('super_admin', 'admin', 'system')
$$;

-- visible_contact_ids reads the grants table, which has its own policy below:
-- it runs with its owner's rights so it always sees every grant.
alter function public.visible_contact_ids(uuid) security definer set search_path = public, pg_temp;

-- 3. Policies. Contacts first, then everything that hangs off a contact.
alter table public.contacts enable row level security;
drop policy if exists contacts_access on public.contacts;
create policy contacts_access on public.contacts to crm_app
  -- created_by: a row just inserted is not yet visible to visible_contact_ids' own snapshot,
  -- and INSERT ... RETURNING must pass this rule.
  using (public.app_sees_all() or created_by = public.app_user() or id in (select public.visible_contact_ids(public.app_user())))
  with check (public.app_sees_all() or created_by = public.app_user() or id in (select public.visible_contact_ids(public.app_user())));

do $$
declare t text;
begin
  foreach t in array array['whatsapp_messages', 'interactions', 'follow_ups', 'portfolio_updates', 'contact_groups']
  loop
    execute format('alter table public.%I enable row level security', t);
    execute format('drop policy if exists %I on public.%I', t || '_access', t);
    execute format(
      'create policy %I on public.%I to crm_app
         using (public.app_sees_all() or contact_id in (select public.visible_contact_ids(public.app_user())))
         with check (public.app_sees_all() or contact_id in (select public.visible_contact_ids(public.app_user())))',
      t || '_access', t);
  end loop;
end
$$;

-- Read state: a person sees and changes only their own rows (the reminder job, as 'system', sees all).
alter table public.contact_reads enable row level security;
drop policy if exists contact_reads_access on public.contact_reads;
create policy contact_reads_access on public.contact_reads to crm_app
  using (user_id = public.app_user() or public.app_role() = 'system')
  with check (user_id = public.app_user() or public.app_role() = 'system');

-- Groups: a user sees the groups they were given; admins all.
alter table public.groups enable row level security;
drop policy if exists groups_access on public.groups;
create policy groups_access on public.groups to crm_app
  using (public.app_sees_all()
         or id in (select g.group_id from public.user_access_grants g where g.user_id = public.app_user() and g.group_id is not null))
  with check (public.app_sees_all());

-- Grants: admins manage them; a person can read their own (the group rule above uses them).
alter table public.user_access_grants enable row level security;
drop policy if exists user_access_grants_read on public.user_access_grants;
drop policy if exists user_access_grants_write on public.user_access_grants;
create policy user_access_grants_read on public.user_access_grants for select to crm_app
  using (public.app_sees_all() or user_id = public.app_user());
create policy user_access_grants_write on public.user_access_grants for all to crm_app
  using (public.app_sees_all()) with check (public.app_sees_all());

commit;
