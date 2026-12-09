-- CREST CRM schema for the Azure PostgreSQL database: the whole database in
-- one file (CRM tables, logins in crm_users, and contact sections).
--
-- The CRM tables were generated 2026-11-04 from the old Supabase database
-- (PostgreSQL 17.6), read from its catalog, so they include the foreign-key
-- ON DELETE rules, CHECK constraints and indexes. crm_users and
-- contact_sections were added on Azure (formerly 002_crm_users.sql and
-- 003_contact_sections.sql) and are at the end of this file.
--
-- After applying it, create the owner's login with `node azure/set-password.mjs`.
--
-- Left out on purpose (Supabase-only, or replaced by code):
--   row-level security and its 11 policies, is_crm_owner() (auth.uid()),
--   grants/revokes for anon/authenticated, storage buckets, the supabase_realtime
--   publication, and the pgcrypto/uuid-ossp extensions (gen_random_uuid() is built
--   into PostgreSQL 13+).
--
-- Run once on an empty database, as the user the app connects with:
--   the whole file is one transaction, so it either all applies or nothing does.

begin;

create table public.contacts (
  id uuid not null default gen_random_uuid(),
  name text not null,
  phone text not null,
  tags text[] default '{}'::text[],
  created_at timestamp with time zone default now(),
  date_saved date,
  email text,
  deleted_at timestamp with time zone,
  whatsapp_summary text,
  whatsapp_summary_generated_at timestamp with time zone,
  notes text,
  last_read_at timestamp with time zone,
  last_message_at timestamp with time zone,
  last_message_text text,
  last_message_direction text,
  company text,
  ai_score smallint,
  ai_score_reason text,
  ai_scored_at timestamp with time zone,
  manual_score smallint,
  manual_score_reason text,
  manual_scored_at timestamp with time zone,
  constraint contacts_pkey PRIMARY KEY (id),
  constraint contacts_ai_score_range CHECK (((ai_score IS NULL) OR ((ai_score >= 1) AND (ai_score <= 5)))),
  constraint contacts_manual_score_range CHECK (((manual_score IS NULL) OR ((manual_score >= 1) AND (manual_score <= 5))))
);

create table public.groups (
  id uuid not null default gen_random_uuid(),
  name text not null,
  created_at timestamp with time zone default now(),
  deleted_at timestamp with time zone,
  constraint groups_pkey PRIMARY KEY (id)
);

create table public.templates (
  id uuid not null default gen_random_uuid(),
  name text not null,
  meta_template_id text,
  variables jsonb default '{}'::jsonb,
  category text,
  approved_at timestamp with time zone,
  created_at timestamp with time zone not null default now(),
  deleted_at timestamp with time zone,
  body_text text,
  language text not null default 'en_US'::text,
  header_format text,
  constraint templates_pkey PRIMARY KEY (id)
);

create table public.broadcasts (
  id uuid not null default gen_random_uuid(),
  message_text text not null,
  media_url text,
  target_type text not null,
  target_ids text[] not null default '{}'::text[],
  status text not null default 'draft'::text,
  scheduled_for timestamp with time zone,
  sent_at timestamp with time zone,
  created_at timestamp with time zone not null default now(),
  deleted_at timestamp with time zone,
  template_id uuid,
  variable_mappings jsonb default '{}'::jsonb,
  send_summary jsonb,
  constraint broadcasts_pkey PRIMARY KEY (id),
  constraint broadcasts_status_check CHECK ((status = ANY (ARRAY['draft'::text, 'scheduled'::text, 'sending'::text, 'sent'::text]))),
  constraint broadcasts_target_type_check CHECK ((target_type = ANY (ARRAY['group'::text, 'tag'::text, 'manual'::text])))
);

create table public.broadcast_recipients (
  id uuid not null default gen_random_uuid(),
  broadcast_id uuid not null,
  contact_id uuid,
  name text,
  phone text,
  email text,
  status text not null default 'pending'::text,
  error text,
  claimed_at timestamp with time zone,
  sent_at timestamp with time zone,
  created_at timestamp with time zone not null default now(),
  wamid text,
  constraint broadcast_recipients_pkey PRIMARY KEY (id),
  constraint broadcast_recipients_broadcast_id_contact_id_key UNIQUE (broadcast_id, contact_id),
  constraint broadcast_recipients_status_check CHECK ((status = ANY (ARRAY['pending'::text, 'sending'::text, 'sent'::text, 'skipped'::text, 'failed'::text])))
);

create table public.contact_groups (
  contact_id uuid not null,
  group_id uuid not null,
  constraint contact_groups_pkey PRIMARY KEY (contact_id, group_id)
);

create table public.follow_ups (
  id uuid not null default gen_random_uuid(),
  contact_id uuid,
  due_date date not null,
  message text,
  is_done boolean default false,
  created_at timestamp with time zone default now(),
  deleted_at timestamp with time zone,
  constraint follow_ups_pkey PRIMARY KEY (id)
);

create table public.interactions (
  id uuid not null default gen_random_uuid(),
  contact_id uuid,
  type text not null,
  note text,
  created_at timestamp with time zone default now(),
  deleted_at timestamp with time zone,
  constraint interactions_pkey PRIMARY KEY (id),
  constraint interactions_type_check CHECK ((type = ANY (ARRAY['meeting'::text, 'follow_up'::text])))
);

create table public.portfolio_updates (
  id uuid not null default gen_random_uuid(),
  contact_id uuid not null,
  title text,
  file_path text not null,
  file_name text not null,
  mime_type text,
  size_bytes bigint,
  source text not null default 'file'::text,
  analysis jsonb,
  analysis_status text not null default 'pending'::text,
  analysis_error text,
  as_of_date date,
  created_at timestamp with time zone not null default now(),
  deleted_at timestamp with time zone,
  constraint portfolio_updates_pkey PRIMARY KEY (id),
  constraint portfolio_updates_analysis_status_check CHECK ((analysis_status = ANY (ARRAY['pending'::text, 'done'::text, 'failed'::text]))),
  constraint portfolio_updates_source_check CHECK ((source = ANY (ARRAY['file'::text, 'paste'::text])))
);

create table public.whatsapp_messages (
  id uuid not null default gen_random_uuid(),
  contact_id uuid,
  direction text not null,
  message_text text,
  media_url text,
  sent_at timestamp with time zone not null,
  created_at timestamp with time zone not null default now(),
  deleted_at timestamp with time zone,
  phone text,
  profile_name text,
  wamid text,
  status text,
  status_error text,
  status_at timestamp with time zone,
  constraint whatsapp_messages_pkey PRIMARY KEY (id),
  constraint whatsapp_messages_direction_check CHECK ((direction = ANY (ARRAY['in'::text, 'out'::text])))
);

create table public.app_settings (
  id text not null default 'default'::text,
  reminder_email_enabled boolean not null default true,
  reminder_email_to text,
  reminder_include_followups boolean not null default true,
  reminder_include_unread boolean not null default true,
  notify_messages boolean not null default true,
  notify_followups boolean not null default true,
  notify_broadcasts boolean not null default true,
  updated_at timestamp with time zone not null default now(),
  constraint app_settings_pkey PRIMARY KEY (id),
  constraint app_settings_id_check CHECK ((id = 'default'::text))
);

-- Foreign keys (added after all tables exist).
alter table public.broadcasts add constraint broadcasts_template_id_fkey FOREIGN KEY (template_id) REFERENCES public.templates(id) ON DELETE SET NULL;
alter table public.broadcast_recipients add constraint broadcast_recipients_broadcast_id_fkey FOREIGN KEY (broadcast_id) REFERENCES public.broadcasts(id) ON DELETE CASCADE;
alter table public.broadcast_recipients add constraint broadcast_recipients_contact_id_fkey FOREIGN KEY (contact_id) REFERENCES public.contacts(id) ON DELETE SET NULL;
alter table public.contact_groups add constraint contact_groups_contact_id_fkey FOREIGN KEY (contact_id) REFERENCES public.contacts(id) ON DELETE CASCADE;
alter table public.contact_groups add constraint contact_groups_group_id_fkey FOREIGN KEY (group_id) REFERENCES public.groups(id) ON DELETE CASCADE;
alter table public.follow_ups add constraint follow_ups_contact_id_fkey FOREIGN KEY (contact_id) REFERENCES public.contacts(id) ON DELETE CASCADE;
alter table public.interactions add constraint interactions_contact_id_fkey FOREIGN KEY (contact_id) REFERENCES public.contacts(id) ON DELETE CASCADE;
alter table public.portfolio_updates add constraint portfolio_updates_contact_id_fkey FOREIGN KEY (contact_id) REFERENCES public.contacts(id) ON DELETE CASCADE;
alter table public.whatsapp_messages add constraint whatsapp_messages_contact_id_fkey FOREIGN KEY (contact_id) REFERENCES public.contacts(id);

-- Indexes (besides the ones behind primary keys and unique constraints).
CREATE INDEX broadcast_recipients_broadcast_status_idx ON public.broadcast_recipients USING btree (broadcast_id, status);
CREATE INDEX idx_broadcasts_scheduled_for ON public.broadcasts USING btree (scheduled_for);
CREATE INDEX idx_broadcasts_status ON public.broadcasts USING btree (status);
CREATE INDEX idx_broadcasts_template_id ON public.broadcasts USING btree (template_id);
CREATE INDEX contact_groups_contact_id_idx ON public.contact_groups USING btree (contact_id);
CREATE INDEX contact_groups_group_id_idx ON public.contact_groups USING btree (group_id);
CREATE INDEX contacts_last_message_at_idx ON public.contacts USING btree (last_message_at DESC NULLS LAST) WHERE (deleted_at IS NULL);
CREATE INDEX contacts_phone_idx ON public.contacts USING btree (phone);
CREATE INDEX contacts_tags_gin_idx ON public.contacts USING gin (tags);
CREATE INDEX idx_contacts_email ON public.contacts USING btree (lower(email));
CREATE INDEX follow_ups_contact_id_idx ON public.follow_ups USING btree (contact_id);
CREATE INDEX follow_ups_pending_due_date_idx ON public.follow_ups USING btree (is_done, due_date) WHERE (deleted_at IS NULL);
CREATE INDEX interactions_contact_id_created_at_idx ON public.interactions USING btree (contact_id, created_at);
CREATE INDEX portfolio_updates_contact_idx ON public.portfolio_updates USING btree (contact_id, created_at DESC);
CREATE INDEX idx_whatsapp_messages_contact_id ON public.whatsapp_messages USING btree (contact_id);
CREATE INDEX idx_whatsapp_messages_sent_at ON public.whatsapp_messages USING btree (sent_at);
CREATE INDEX whatsapp_messages_contact_direction_sent_at_idx ON public.whatsapp_messages USING btree (contact_id, direction, sent_at) WHERE (deleted_at IS NULL);
CREATE INDEX whatsapp_messages_unmatched_phone_idx ON public.whatsapp_messages USING btree (phone) WHERE (contact_id IS NULL);
CREATE UNIQUE INDEX whatsapp_messages_wamid_unique ON public.whatsapp_messages USING btree (wamid) WHERE (wamid IS NOT NULL);

-- Functions.
CREATE OR REPLACE FUNCTION public.bulk_change_contact_tags(p_ids uuid[], p_mode text, p_tag text)
 RETURNS integer
 LANGUAGE plpgsql
AS $function$
declare
  n integer := 0;
begin
  if p_mode = 'add' then
    update public.contacts
    set tags = coalesce(tags, '{}') || p_tag
    where id = any(p_ids)
      and deleted_at is null
      and not (p_tag = any(coalesce(tags, '{}')));
  elsif p_mode = 'remove' then
    update public.contacts
    set tags = array_remove(coalesce(tags, '{}'), p_tag)
    where id = any(p_ids)
      and deleted_at is null
      and p_tag = any(coalesce(tags, '{}'));
  elsif p_mode = 'replace' then
    update public.contacts
    set tags = array[p_tag]
    where id = any(p_ids)
      and deleted_at is null
      and tags is distinct from array[p_tag];
  else
    raise exception 'Unknown mode %', p_mode;
  end if;
  get diagnostics n = row_count;
  return n;
end;
$function$;

CREATE OR REPLACE FUNCTION public.bulk_update_contacts(p_rows jsonb)
 RETURNS integer
 LANGUAGE plpgsql
AS $function$
declare
  n integer := 0;
begin
  update public.contacts c
  set name = coalesce(r.name, c.name),
      email = coalesce(r.email, c.email),
      company = coalesce(r.company, c.company),
      notes = coalesce(r.notes, c.notes),
      date_saved = coalesce(r.date_saved, c.date_saved),
      tags = coalesce(r.tags, c.tags)
  from jsonb_to_recordset(p_rows) as r(
    id uuid,
    name text,
    email text,
    company text,
    notes text,
    date_saved date,
    tags text[]
  )
  where c.id = r.id
    and c.deleted_at is null;
  get diagnostics n = row_count;
  return n;
end;
$function$;

CREATE OR REPLACE FUNCTION public.claim_broadcast_recipients(p_broadcast_id uuid, p_limit integer)
 RETURNS SETOF broadcast_recipients
 LANGUAGE sql
 SET search_path TO 'public'
AS $function$
  update public.broadcast_recipients r
  set status = 'sending', claimed_at = now()
  where r.id in (
    select id from public.broadcast_recipients
    where broadcast_id = p_broadcast_id and status = 'pending'
    order by created_at, id
    limit p_limit
    for update skip locked
  )
  returning r.*;
$function$;

CREATE OR REPLACE FUNCTION public.touch_contact_last_message()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
begin
  if new.contact_id is not null and new.deleted_at is null then
    update public.contacts
    set last_message_at = new.sent_at,
        -- Encrypted text is copied whole (cutting it would break it); the app
        -- shortens the preview after decrypting (migrations/002). No plain
        -- "Attachment" placeholder: the app shows it for an empty preview (migrations/003).
        last_message_text = case
          when new.message_text like 'enc:v1:%' then new.message_text
          else left(coalesce(btrim(new.message_text), ''), 120)
        end,
        last_message_direction = new.direction
    where id = new.contact_id
      and (last_message_at is null or last_message_at <= new.sent_at);
  end if;
  return new;
end;
$function$;

-- Per-user unread (formerly azure/migrations/009_per_user_unread.sql).
create table public.contact_reads (
  user_id    uuid not null references public.crm_users (id) on delete cascade,
  contact_id uuid not null references public.contacts (id) on delete cascade,
  read_at    timestamp with time zone not null default now(),
  primary key (user_id, contact_id)
);

create index contact_reads_contact_idx on public.contact_reads (contact_id);

create or replace function public.unread_conversations(p_user uuid default null)
 returns table(contact_id uuid, unread_count bigint, last_message_at timestamp with time zone, last_message_text text, last_media_url text)
 language sql
 stable
as $function$
  select
    m.contact_id,
    count(*) as unread_count,
    max(m.sent_at) as last_message_at,
    (array_agg(m.message_text order by m.sent_at desc))[1] as last_message_text,
    (array_agg(m.media_url order by m.sent_at desc))[1] as last_media_url
  from public.whatsapp_messages m
  join public.contacts c
    on c.id = m.contact_id
   and c.deleted_at is null
  where m.direction = 'in'
    and m.deleted_at is null
    and m.sent_at > greatest(
      coalesce(c.last_read_at, '-infinity'::timestamptz),
      case
        when p_user is not null then coalesce(
          (select r.read_at from public.contact_reads r where r.contact_id = c.id and r.user_id = p_user),
          '-infinity'::timestamptz)
        else coalesce(
          (select max(r.read_at) from public.contact_reads r where r.contact_id = c.id),
          '-infinity'::timestamptz)
      end
    )
    and m.sent_at > coalesce(
      (
        select max(o.sent_at)
        from public.whatsapp_messages o
        where o.contact_id = c.id
          and o.direction = 'out'
          and o.deleted_at is null
      ),
      '-infinity'::timestamptz
    )
  group by m.contact_id
  order by max(m.sent_at) desc;
$function$;

-- Triggers.
CREATE TRIGGER whatsapp_messages_touch_contact AFTER INSERT OR UPDATE OF contact_id ON public.whatsapp_messages FOR EACH ROW EXECUTE FUNCTION touch_contact_last_message();

-- Logins (formerly azure/002_crm_users.sql). One row per person who can sign
-- in; the owner's id is CRM_OWNER_ID. Passwords are stored only as bcrypt
-- hashes; set one with `node azure/set-password.mjs`.
create table public.crm_users (
  id uuid not null default gen_random_uuid(),
  email text not null,
  name text,
  password_hash text not null,
  created_at timestamp with time zone not null default now(),
  password_updated_at timestamp with time zone not null default now(),
  last_login_at timestamp with time zone,
  constraint crm_users_pkey primary key (id),
  constraint crm_users_email_lower check (email = lower(email)),
  constraint crm_users_password_hash_bcrypt check (password_hash like '$2%')
);

create unique index crm_users_email_unique on public.crm_users (email);

-- One-time sign-in codes sent by email (formerly azure/migrations/006_login_codes.sql).
create table public.login_codes (
  token_hash  text primary key,
  user_id     uuid not null references public.crm_users (id) on delete cascade,
  code_hash   text not null,
  attempts    integer not null default 0,
  expires_at  timestamp with time zone not null,
  used_at     timestamp with time zone,
  created_at  timestamp with time zone not null default now()
);
create index login_codes_user_created_idx on public.login_codes (user_id, created_at);

-- Contact sections (formerly azure/003_contact_sections.sql): each contact
-- belongs to one section, shown as tabs on the Contacts and Investors pages.
create table public.contact_sections (
  id uuid not null default gen_random_uuid(),
  name text not null,
  sort_order integer not null default 0,
  created_at timestamp with time zone not null default now(),
  constraint contact_sections_pkey primary key (id),
  constraint contact_sections_name_not_blank check (btrim(name) <> '')
);

create unique index contact_sections_name_unique on public.contact_sections (lower(name));

alter table public.contacts
  add column section_id uuid references public.contact_sections(id) on delete restrict;

create index contacts_section_id_idx on public.contacts (section_id);

-- Starting sections; rename them in the app (Contacts -> Manage sections).
insert into public.contact_sections (name, sort_order) values ('Tab 1', 1), ('Tab 2', 2);

-- Field encryption groundwork (formerly azure/migrations/001_encryption.sql).
-- Fingerprints (never the keys) of the encryption keys the data uses; written
-- only by azure/register-keys.mjs; not part of backups.
create table public.encryption_keys (
  key_id      text primary key,
  fingerprint text not null,
  created_at  timestamp with time zone not null default now()
);

-- Same for the backup file keys (formerly azure/migrations/005_backup_encryption_keys.sql).
create table public.backup_encryption_keys (
  key_id      text primary key,
  fingerprint text not null,
  created_at  timestamp with time zone not null default now()
);

-- Blind-index hashes (HMAC-SHA256 hex) for exact lookups on encrypted phone/email.
alter table public.contacts             add column phone_hash text;
alter table public.contacts             add column email_hash text;
alter table public.whatsapp_messages    add column phone_hash text;
alter table public.broadcast_recipients add column phone_hash text;

create index contacts_phone_hash_idx on public.contacts (phone_hash);
create index contacts_email_hash_idx on public.contacts (email_hash);
create index whatsapp_messages_unmatched_phone_hash_idx
  on public.whatsapp_messages (phone_hash) where (contact_id is null);
create index broadcast_recipients_phone_hash_idx on public.broadcast_recipients (phone_hash);

-- One lookup hash per contact tag, for tag filters on encrypted tags
-- (formerly azure/migrations/003_encrypted_tags.sql).
alter table public.contacts add column tag_hashes text[];
create index contacts_tag_hashes_gin_idx on public.contacts using gin (tag_hashes);

-- Activity log (formerly azure/migrations/007_activity_log.sql): who did what.
-- Append-only (trigger below); `details` and `ip` are encrypted; no foreign
-- keys so entries outlive deleted logins and contacts. Backed up, never restored.
create table public.activity_log (
  id           bigint generated always as identity primary key,
  occurred_at  timestamp with time zone not null default now(),
  actor_id     uuid,
  actor_role   text,
  action       text not null,
  entity_type  text,
  entity_id    text,
  contact_id   uuid,
  outcome      text not null default 'success' check (outcome in ('success', 'denied', 'failed')),
  details      text,
  ip_hash      text,
  ip           text,
  user_agent   text,
  request_id   uuid
);

create index activity_log_occurred_idx on public.activity_log (occurred_at desc);
create index activity_log_actor_idx    on public.activity_log (actor_id, occurred_at desc);
create index activity_log_contact_idx  on public.activity_log (contact_id, occurred_at desc);
create index activity_log_action_idx   on public.activity_log (action, occurred_at desc);

create function public.activity_log_append_only()
returns trigger
language plpgsql
as $function$
begin
  if coalesce(current_setting('app.activity_log_retention', true), '') = 'on' then
    if tg_op = 'DELETE' then
      return old;
    end if;
    -- An update may only empty `details` (forget_contact_in_activity_log): who did what, and
    -- when, can't be rewritten. It keeps the new row (returning the old one would undo it).
    if tg_op = 'UPDATE' and new.details is null and (to_jsonb(new) - 'details') = (to_jsonb(old) - 'details') then
      return new;
    end if;
  end if;
  raise exception 'activity_log is append-only (% refused)', tg_op;
end;
$function$;

create trigger activity_log_no_change
  before update or delete on public.activity_log
  for each row execute function public.activity_log_append_only();

create trigger activity_log_no_truncate
  before truncate on public.activity_log
  for each statement execute function public.activity_log_append_only();

-- Roles and access (formerly azure/migrations/008_roles_and_access.sql).
-- The first login (azure/set-password.mjs) is always a super admin.
alter table public.crm_users
  add column role text not null default 'user'
    constraint crm_users_role_check check (role in ('super_admin', 'admin', 'user')),
  add column status text not null default 'active'
    constraint crm_users_status_check check (status in ('active', 'disabled')),
  add column must_change_password boolean not null default false,
  add column created_by uuid,
  add column disabled_at timestamp with time zone;

-- Which contacts, sections, groups or tags a user may see.
create table public.user_access_grants (
  id          uuid primary key default gen_random_uuid(),
  user_id     uuid not null references public.crm_users (id) on delete cascade,
  contact_id  uuid references public.contacts (id) on delete cascade,
  section_id  uuid references public.contact_sections (id) on delete cascade,
  group_id    uuid references public.groups (id) on delete cascade,
  tag_hash    text,
  granted_by  uuid,
  granted_at  timestamp with time zone not null default now(),
  note        text,
  constraint user_access_grants_one_target
    check (num_nonnulls(contact_id, section_id, group_id, tag_hash) = 1)
);
create unique index user_access_grants_contact_uq on public.user_access_grants (user_id, contact_id) where contact_id is not null;
create unique index user_access_grants_section_uq on public.user_access_grants (user_id, section_id) where section_id is not null;
create unique index user_access_grants_group_uq   on public.user_access_grants (user_id, group_id)   where group_id   is not null;
create unique index user_access_grants_tag_uq     on public.user_access_grants (user_id, tag_hash)   where tag_hash   is not null;
create index user_access_grants_contact_idx on public.user_access_grants (contact_id);

-- "Who did it" columns (no foreign keys: history outlives a removed login).
alter table public.contacts          add column created_by uuid;
alter table public.interactions      add column created_by uuid, add column updated_by uuid;
alter table public.follow_ups        add column created_by uuid, add column completed_by uuid, add column assigned_to uuid;
alter table public.whatsapp_messages add column sent_by uuid, add column origin text
  constraint whatsapp_messages_origin_check check (origin is null or origin in ('user', 'broadcast', 'auto_reply', 'system'));
alter table public.broadcasts        add column created_by uuid, add column sent_by uuid;
alter table public.portfolio_updates add column created_by uuid;
alter table public.groups            add column created_by uuid;
alter table public.contact_sections  add column created_by uuid;
alter table public.templates         add column created_by uuid;
create index contacts_created_by_idx on public.contacts (created_by) where created_by is not null;

-- What a user can see: contacts they added, or were given directly, through
-- a section, a group or a tag. Deleted contacts never.
create function public.visible_contact_ids(p_user uuid)
returns setof uuid
language plpgsql
stable
as $function$
begin
  -- Starts from the user's grants and uses the indexes on contacts (id, section_id,
  -- tag_hashes, created_by) and contact_groups (group_id) instead of testing every
  -- contact ("x is not null" lets each branch use the matching partial unique index on
  -- user_access_grants). plpgsql keeps the plan between calls (migration 012).
  return query
    select c.id from public.contacts c
     where c.created_by = p_user and c.deleted_at is null
    union
    select c.id from public.user_access_grants g
      join public.contacts c on c.id = g.contact_id
     where g.user_id = p_user and g.contact_id is not null and c.deleted_at is null
    union
    select c.id from public.user_access_grants g
      join public.contacts c on c.section_id = g.section_id
     where g.user_id = p_user and g.section_id is not null and c.deleted_at is null
    union
    select c.id from public.user_access_grants g
      join public.contacts c on c.tag_hashes @> array[g.tag_hash]
     where g.user_id = p_user and g.tag_hash is not null and c.deleted_at is null
    union
    select c.id from public.user_access_grants g
      join public.contact_groups cg on cg.group_id = g.group_id
      join public.contacts c on c.id = cg.contact_id
     where g.user_id = p_user and g.group_id is not null and c.deleted_at is null;
end;
$function$;

-- Row-level security (formerly azure/migrations/010_row_level_security.sql).
-- Applies only to the crm_app login; see azure/GO_LIVE_ROW_LEVEL_SECURITY.md.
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
-- The key tables: the app reads them and adds a new key's fingerprint, nothing else (migration 012).
revoke update, delete, truncate on public.encryption_keys from crm_app;
revoke update, delete, truncate on public.backup_encryption_keys from crm_app;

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


-- Retention and erasure (formerly azure/migrations/011_retention.sql): erased
-- contact ids (kept for good) for re-erasing after a restore, and the only ways to delete from
-- or blank entries in the activity log (fixed periods, owner rights).
create table if not exists public.erased_contacts (
  contact_id uuid primary key,
  erased_at  timestamp with time zone not null default now(),
  -- The phone hash (not the number): a restore can bring back unlinked messages from it.
  phone_hash text
);

-- Files an erasure couldn't remove (storage unreachable); the nightly job tries again.
-- bucket 'contact-folders' with path = the contact id stands for that contact's upload folders.
create table if not exists public.erasure_pending_files (
  bucket   text not null,
  path     text not null,
  added_at timestamp with time zone not null default now(),
  primary key (bucket, path)
);

-- Erasing finds a contact's entries by entity_id too.
create index if not exists activity_log_entity_idx on public.activity_log (entity_id);

create or replace function public.activity_is_security(p_action text, p_outcome text)
returns boolean
language sql
immutable
as $function$
  select p_outcome <> 'success'
      or p_action like 'auth.%' or p_action like 'security.%' or p_action like 'user.%'
      or p_action like 'access.%' or p_action like 'backup.%' or p_action like 'export.%'
      or p_action like 'contact.bulk_%' or p_action like 'retention.%'
      or p_action in ('contact.delete', 'contact.import', 'contact.erased', 'settings.update');
$function$;

create or replace function public.purge_activity_log()
returns table (kind text, removed bigint)
language plpgsql
security definer
set search_path = public, pg_temp
as $function$
declare
  n bigint;
begin
  perform set_config('app.activity_log_retention', 'on', true);

  delete from public.activity_log
   where action = 'contact.view' and outcome = 'success' and occurred_at < now() - interval '6 months';
  get diagnostics n = row_count;
  kind := 'contact_views'; removed := n; return next;

  delete from public.activity_log
   where not (action = 'contact.view' and outcome = 'success') and not public.activity_is_security(action, outcome)
     and occurred_at < now() - interval '1 year';
  get diagnostics n = row_count;
  kind := 'other'; removed := n; return next;

  delete from public.activity_log
   where public.activity_is_security(action, outcome) and occurred_at < now() - interval '2 years';
  get diagnostics n = row_count;
  kind := 'security'; removed := n; return next;

  perform set_config('app.activity_log_retention', 'off', true);
end;
$function$;

create or replace function public.forget_contact_in_activity_log(p_contact uuid)
returns bigint
language plpgsql
security definer
set search_path = public, pg_temp
as $function$
declare
  n bigint;
begin
  -- Only for an erased contact (erasing deletes the row and records the id first, in the same
  -- transaction): the app can't use this to blank the history of a live contact, or of a
  -- login, group or anything else with that id.
  if not exists (select 1 from public.erased_contacts where contact_id = p_contact) then
    raise exception 'contact % was not erased', p_contact;
  end if;
  if exists (select 1 from public.contacts where id = p_contact) then
    raise exception 'contact % still exists; erase it first', p_contact;
  end if;
  perform set_config('app.activity_log_retention', 'on', true);
  update public.activity_log
     set details = null
   where (contact_id = p_contact or (entity_type = 'contact' and entity_id = p_contact::text)) and details is not null
     and action <> 'contact.erased';  -- an earlier erasure's counts hold nothing personal
  get diagnostics n = row_count;
  perform set_config('app.activity_log_retention', 'off', true);
  return n;
end;
$function$;

revoke all on function public.purge_activity_log() from public;
revoke all on function public.forget_contact_in_activity_log(uuid) from public;

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'crm_app') then
    -- Kept for good: the app can add ids but never change or remove them.
    grant select, insert on public.erased_contacts to crm_app;
    revoke update, delete, truncate on public.erased_contacts from crm_app;
    grant select, insert, delete on public.erasure_pending_files to crm_app;
    revoke update, truncate on public.erasure_pending_files from crm_app;
    grant execute on function public.purge_activity_log() to crm_app;
    grant execute on function public.forget_contact_in_activity_log(uuid) to crm_app;
  end if;
end
$$;

commit;
