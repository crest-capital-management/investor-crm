-- 008: roles and access groundwork (admin hierarchy, step 1; admin-hierarchy-plan.md).
--
-- 1. Roles on logins: crm_users.role (super_admin | admin | user) and status
--    (active | disabled). Every login that exists when this runs becomes a
--    super admin (Aditya, 1 Dec 2026), so nobody loses access. Logins added
--    later get the role chosen in azure/set-password.mjs (default: user).
-- 2. user_access_grants: which contacts, sections, groups or tags a user may
--    see. Empty until the Users & access screens (step 4); read from step 3.
-- 3. "Who did it" columns (created_by, sent_by, ...), filled from step 2 on.
--    Plain uuids without foreign keys, like activity_log: history must outlive
--    a removed login. Existing rows stay null ("before tracking").
-- 4. visible_contact_ids(user): the one definition of "what a user can see".
--
-- Apply BEFORE deploying the step 1 code: from then on every request reads the
-- role and status. Works with the older code too (it ignores the new columns
-- and tables). Safe to run twice: the "everyone is a super admin" update only
-- runs in the same transaction that adds the role column.
-- Apply with:  node azure/run-sql.mjs azure/migrations/008_roles_and_access.sql
begin;

-- 1. Roles ---------------------------------------------------------------
do $$
begin
  if not exists (
    select 1 from information_schema.columns
     where table_schema = 'public' and table_name = 'crm_users' and column_name = 'role'
  ) then
    alter table public.crm_users
      add column role text not null default 'user'
        constraint crm_users_role_check check (role in ('super_admin', 'admin', 'user'));
    -- Today's logins keep full access.
    update public.crm_users set role = 'super_admin';
  end if;
end
$$;

alter table public.crm_users
  add column if not exists status text not null default 'active',
  add column if not exists must_change_password boolean not null default false,
  add column if not exists created_by uuid,
  add column if not exists disabled_at timestamp with time zone;

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'crm_users_status_check') then
    alter table public.crm_users
      add constraint crm_users_status_check check (status in ('active', 'disabled'));
  end if;
end
$$;

-- 2. Access grants -------------------------------------------------------
create table if not exists public.user_access_grants (
  id          uuid primary key default gen_random_uuid(),
  user_id     uuid not null references public.crm_users (id) on delete cascade,
  contact_id  uuid references public.contacts (id) on delete cascade,
  section_id  uuid references public.contact_sections (id) on delete cascade,
  group_id    uuid references public.groups (id) on delete cascade,
  tag_hash    text,
  granted_by  uuid,
  granted_at  timestamp with time zone not null default now(),
  note        text,   -- optional reason, encrypted
  constraint user_access_grants_one_target
    check (num_nonnulls(contact_id, section_id, group_id, tag_hash) = 1)
);
create unique index if not exists user_access_grants_contact_uq on public.user_access_grants (user_id, contact_id) where contact_id is not null;
create unique index if not exists user_access_grants_section_uq on public.user_access_grants (user_id, section_id) where section_id is not null;
create unique index if not exists user_access_grants_group_uq   on public.user_access_grants (user_id, group_id)   where group_id   is not null;
create unique index if not exists user_access_grants_tag_uq     on public.user_access_grants (user_id, tag_hash)   where tag_hash   is not null;
create index if not exists user_access_grants_contact_idx on public.user_access_grants (contact_id);

-- 3. Who did it ----------------------------------------------------------
alter table public.contacts          add column if not exists created_by uuid;
alter table public.interactions      add column if not exists created_by uuid,
                                     add column if not exists updated_by uuid;
alter table public.follow_ups        add column if not exists created_by uuid,
                                     add column if not exists completed_by uuid,
                                     add column if not exists assigned_to uuid;
alter table public.whatsapp_messages add column if not exists sent_by uuid,
                                     add column if not exists origin text;
alter table public.broadcasts        add column if not exists created_by uuid,
                                     add column if not exists sent_by uuid;
alter table public.portfolio_updates add column if not exists created_by uuid;
alter table public.groups            add column if not exists created_by uuid;
alter table public.contact_sections  add column if not exists created_by uuid;
alter table public.templates         add column if not exists created_by uuid;

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'whatsapp_messages_origin_check') then
    alter table public.whatsapp_messages
      add constraint whatsapp_messages_origin_check
      check (origin is null or origin in ('user', 'broadcast', 'auto_reply', 'system'));
  end if;
end
$$;

create index if not exists contacts_created_by_idx on public.contacts (created_by) where created_by is not null;

-- 4. Who can see which contacts (after the columns above: it reads contacts.created_by) -----------------------------------------
-- A user sees a contact they added, or one they were given directly, through
-- its section, one of its groups or one of its tags. Deleted contacts never.
-- (Super admins and admins see everything; the app doesn't call this for them.)
create or replace function public.visible_contact_ids(p_user uuid)
returns setof uuid
language sql
stable
as $function$
  select c.id
    from public.contacts c
   where c.deleted_at is null
     and (
       c.created_by = p_user
       or exists (
         select 1
           from public.user_access_grants g
          where g.user_id = p_user
            and (
              g.contact_id = c.id
              or g.section_id = c.section_id
              or g.tag_hash = any (c.tag_hashes)
              or g.group_id in (select cg.group_id from public.contact_groups cg where cg.contact_id = c.id)
            )
       )
     )
$function$;

commit;
