-- 012: faster contact access for users, and tighter rights on the key tables.
--
-- 1. visible_contact_ids(user) (migration 010) is rewritten. Every query a
--    user (role 'user') makes on contacts or a table that hangs off a contact
--    calls it once (through the crm_app policies, and lib/access.ts on any
--    login); the admin screens that show who can see a contact call it too
--    (lib/user-access.ts). It tested each contact against the grants (all ~3,100
--    contacts, every time) and, being a SQL function with a SET clause, was
--    planned from scratch on every call. Measured on a copy of live as crm_app
--    (9 Dec 2026), a user's contact count went from ~100 ms to ~30 ms and a
--    follow-ups count from ~80 ms to ~8 ms. It now starts from the user's few
--    grants and uses the indexes, in plpgsql, which keeps its plan. It returns
--    exactly the same contacts (checked with section, contact, group and tag
--    grants).
-- 2. crm_app can no longer change or delete rows in encryption_keys and
--    backup_encryption_keys. The app only reads them and adds a new key's
--    fingerprint (insert ... on conflict do nothing).
--
-- Apply with the OWNER login (not crm_app; it fails cleanly with "must be owner"),
-- see azure/GO_LIVE_FASTER_CONTACT_ACCESS.md. Works with the code before and after
-- (no code uses anything new). Safe to run twice.
begin;

create or replace function public.visible_contact_ids(p_user uuid)
returns setof uuid
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $function$
begin
  -- Starts from the user's grants and uses the indexes on contacts (id, section_id,
  -- tag_hashes, created_by) and contact_groups (group_id) instead of testing every
  -- contact ("x is not null" lets each branch use the matching partial unique index on
  -- user_access_grants). plpgsql keeps the plan between calls.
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

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'crm_app') then
    revoke update, delete, truncate on public.encryption_keys from crm_app;
    revoke update, delete, truncate on public.backup_encryption_keys from crm_app;
  end if;
end
$$;

commit;
