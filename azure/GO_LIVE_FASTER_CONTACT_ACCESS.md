# Go-live: faster contact access for users (migration 012)

What it does:
- **Users (role "user") get faster pages.** Every query a user makes on contacts, or on anything that hangs off a contact (chats, notes, follow-ups, portfolio updates), asks the database which contacts that user may see. That check tested all ~3,100 contacts and was planned from scratch each time. Measured on a copy of live as `crm_app` (9 Dec 2026): a user's contact count ~100 ms → ~30 ms, the first 50 contacts ~95 ms → ~20 ms, a follow-ups count ~80 ms → ~8 ms. Pages run several such queries. Admin screens that show who can see a contact (Users → Access, the "Visible to" filter) use the same check and get quicker too.
- Users see exactly the same contacts as before (checked with section, single-contact, group and tag grants; deleted contacts stay hidden; a user still sees the contacts they added).
- `crm_app` can no longer change or delete rows in `encryption_keys` and `backup_encryption_keys` (the app only reads them and adds a new key's fingerprint).
- No code change. The speed-up applies at once, on any login; the rights change matters once the app connects as `crm_app`.

## Steps

1. **Migration**, with the **owner login** (the one migration 010 was applied with), not `crm_app` (that fails cleanly with "must be owner"). Either with `psql` as the owner:
   ```
   psql -d crest_crm -f azure/migrations/012_faster_contact_access.sql
   ```
   or with `node azure/run-sql.mjs azure/migrations/012_faster_contact_access.sql` while `AZURE_CONNECTION_STRING` holds the owner's connection string for that one command (a value already in the environment wins over `.env.local`; type the password at a prompt rather than on the command line, so it stays out of the shell history). Type `crest_crm` when asked. Safe to run twice. Takes effect at once, no restart or deploy needed.
2. **Check:** sign in as a user (not an admin); Contacts shows the same count as before, and pages open quicker.

## Rollback

With the owner login, put the old function back (as in migrations 008 and 010). The rights change can stay.
```sql
create or replace function public.visible_contact_ids(p_user uuid)
returns setof uuid language sql stable security definer set search_path = public, pg_temp
as $function$
  select c.id from public.contacts c
   where c.deleted_at is null
     and (c.created_by = p_user
          or exists (select 1 from public.user_access_grants g
                      where g.user_id = p_user
                        and (g.contact_id = c.id or g.section_id = c.section_id
                             or g.tag_hash = any (c.tag_hashes)
                             or g.group_id in (select cg.group_id from public.contact_groups cg where cg.contact_id = c.id))))
$function$;
```
