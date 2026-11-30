-- 007: activity log (TSK-38 package 8; step 0 of admin-hierarchy-plan.md).
-- A record of who did what: sign-ins (and failed ones), password changes,
-- logins added or removed, backups, restores, exports, contact deletes, bulk
-- changes, broadcasts, settings. Written only through lib/activity.ts (and the
-- login scripts). Personal details (`details`, `ip`) are stored encrypted.
--
-- Append-only: a trigger refuses every UPDATE, DELETE and TRUNCATE, unless the
-- transaction has set app.activity_log_retention = 'on' (only the retention
-- job of package 11 will). No foreign keys on purpose: entries must outlive a
-- deleted login or contact, and a restore must never touch them.
--
-- Apply BEFORE deploying the code that writes it. Works with the older code
-- too (it ignores the table). Safe to run twice.
-- Apply with:  node azure/run-sql.mjs azure/migrations/007_activity_log.sql
begin;

create table if not exists public.activity_log (
  id           bigint generated always as identity primary key,
  occurred_at  timestamp with time zone not null default now(),
  actor_id     uuid,           -- crm_users.id; null = system, script or unknown email
  actor_role   text,           -- role at the time (filled from the roles step on)
  action       text not null,  -- e.g. 'auth.login', 'contact.delete'
  entity_type  text,           -- 'user', 'contact', 'backup', 'broadcast', ...
  entity_id    text,
  contact_id   uuid,
  outcome      text not null default 'success' check (outcome in ('success', 'denied', 'failed')),
  details      text,           -- JSON, encrypted (lib/encryption.ts encryptJson)
  ip_hash      text,           -- keyed hash of the address, to group events from one address
  ip           text,           -- the address, encrypted
  user_agent   text,
  request_id   uuid
);

create index if not exists activity_log_occurred_idx on public.activity_log (occurred_at desc);
create index if not exists activity_log_actor_idx    on public.activity_log (actor_id, occurred_at desc);
create index if not exists activity_log_contact_idx  on public.activity_log (contact_id, occurred_at desc);
create index if not exists activity_log_action_idx   on public.activity_log (action, occurred_at desc);

create or replace function public.activity_log_append_only()
returns trigger
language plpgsql
as $function$
begin
  if coalesce(current_setting('app.activity_log_retention', true), '') = 'on' then
    return coalesce(old, new);
  end if;
  raise exception 'activity_log is append-only (% refused)', tg_op;
end;
$function$;

drop trigger if exists activity_log_no_change on public.activity_log;
create trigger activity_log_no_change
  before update or delete on public.activity_log
  for each row execute function public.activity_log_append_only();

drop trigger if exists activity_log_no_truncate on public.activity_log;
create trigger activity_log_no_truncate
  before truncate on public.activity_log
  for each statement execute function public.activity_log_append_only();

commit;
