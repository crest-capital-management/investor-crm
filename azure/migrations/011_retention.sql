-- 011: retention and erasure (VAPT package 11; vapt-11-plan.md).
--
-- 1. erased_contacts: the ids of contacts erased for good, kept for good (a
--    backup of any age can be uploaded and restored). A restore brings an
--    erased person back; the app erases them again straight after, and the
--    nightly job catches any it missed (lib/contact-erasure.ts). No name or
--    phone is kept, only the id. Not in backups, never restored.
-- 2. purge_activity_log(): the nightly retention job's only way to delete from
--    the append-only activity log. The periods are fixed here, so the app can
--    never remove a recent entry:
--      security events (sign-ins, refusals, logins and roles, access, backups,
--      exports, deletes, imports, erasures, settings; anything denied or
--      failed)                                   2 years
--      "contact opened"                          6 months
--      everything else                           1 year
-- 3. forget_contact_in_activity_log(id): for an erased contact (refused while
--    the contact exists), empties the `details` of its entries (they may name
--    the person). Who did what, and when, stays. Index on entity_id for it.
--
-- 4. activity_log_append_only() (migration 007) is replaced: when the retention
--    setting is on it returned the OLD row for an update too, which silently
--    undid the update. It now keeps the new row; everything else is unchanged.
--
-- Both functions run with the owner's rights (security definer): crm_app still
-- has no update or delete on activity_log itself (migration 010).
--
-- Apply BEFORE deploying the code that uses it. Works with the older code too
-- (it uses none of the new parts, and the trigger fix changes nothing for it).
-- Safe to run twice.
-- Apply with:  node azure/run-sql.mjs azure/migrations/011_retention.sql
begin;

create table if not exists public.erased_contacts (
  contact_id uuid primary key,
  erased_at  timestamp with time zone not null default now()
);

-- Erasing finds a contact's entries by entity_id too.
create index if not exists activity_log_entity_idx on public.activity_log (entity_id);

create or replace function public.activity_log_append_only()
returns trigger
language plpgsql
as $function$
begin
  if coalesce(current_setting('app.activity_log_retention', true), '') = 'on' then
    -- An allowed update must keep the new row (returning the old one would silently undo it).
    if tg_op = 'UPDATE' then
      return new;
    end if;
    return old;
  end if;
  raise exception 'activity_log is append-only (% refused)', tg_op;
end;
$function$;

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
   where action = 'contact.view' and occurred_at < now() - interval '6 months';
  get diagnostics n = row_count;
  kind := 'contact_views'; removed := n; return next;

  delete from public.activity_log
   where action <> 'contact.view' and not public.activity_is_security(action, outcome)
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
  -- Only for a contact that is gone (erasing deletes the row first, in the same transaction):
  -- the app can't use this to blank the history of a live contact.
  if exists (select 1 from public.contacts where id = p_contact) then
    raise exception 'contact % still exists; erase it first', p_contact;
  end if;
  perform set_config('app.activity_log_retention', 'on', true);
  update public.activity_log
     set details = null
   where (contact_id = p_contact or entity_id = p_contact::text) and details is not null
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
    grant select, insert, delete on public.erased_contacts to crm_app;
    grant execute on function public.purge_activity_log() to crm_app;
    grant execute on function public.forget_contact_in_activity_log(uuid) to crm_app;
  end if;
end
$$;

commit;
