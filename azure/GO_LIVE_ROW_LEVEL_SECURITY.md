# Go-live: row-level security (admin hierarchy, step 7)

What it is: a safety net inside the database. Until now each query limited a
user to their own contacts by itself (`lib/access.ts`). With this change the
database refuses too: the app connects as a new login, `crm_app`, and every query
tells the database who is asking. A user's query can never return a contact they
were not given, even if a developer forgets the filter. A query that says nobody
is asking gets no rows (so a mistake shows up as an empty page, not as a leak).

What the user sees: nothing changes. Admins and super admins see everything.

## What is in the release

- `azure/migrations/010_row_level_security.sql`: creates the `crm_app` login
  (no superuser, no bypass of row-level security, owns nothing), gives it the
  table rights it needs (the activity log can be added to and read, never
  changed or deleted), and adds the policies on contacts, messages,
  interactions, follow-ups, portfolio updates, groups, group members, read
  state and access grants.
- The code now says who is asking on every query (`dbAs(principal)`; `dbSystem`
  for the WhatsApp webhook, scheduled jobs, backups and restore). A new lint
  check fails if a file reads contact tables without one of them.
- Applying the migration changes nothing by itself: the policies apply to
  `crm_app` only, and the app keeps using its current login until step 4 below.

## Before the deploy (Sharath, on the server)

1. Take a backup (Settings → Backups, or the usual one).
2. Apply the migration with the current (owner) login:
   `node azure/run-sql.mjs azure/migrations/010_row_level_security.sql`
3. Set the new login's password (pick a long random one; do not put it in a file
   in the repo or send it in chat):
   `psql -d crest_crm -c "alter role crm_app with password '<new password>'"`

## Deploy

Deploy the merged `master` as usual. It still connects with the old login, so
this step is safe on its own. Check the site works (sign in, open Contacts).

## Switch the app to `crm_app` (Sharath)

1. In the server's environment, change `AZURE_CONNECTION_STRING` to use
   `crm_app` and its password (same host and database `crest_crm`), then restart.
2. **Rollback, if anything is wrong:** put the old connection string back and
   restart. No data was changed, so nothing else is needed.

## After the switch (Aditya)

1. Sign in as a super admin: Contacts, Investors, Groups and Dashboard show the
   usual numbers; open a contact with chat history.
2. Send a test WhatsApp message to a number you own and reply to it: it appears
   (the webhook works as `system`).
3. Mark a conversation read; add a note; add a follow-up.
4. Sign in as a test user (role User) with no access: Contacts is empty. Give one
   section on its Access page: only that section appears; nothing else.
5. Settings → Backups: make a backup now and check it lists the usual tables and
   row counts.
6. Next morning: the 10:00 follow-up reminder email arrives.

If any page is empty for an admin, roll back (above) and tell Aditya which page.

## Later migrations

A new migration that adds a table needs no extra grant: the default rights set
up here cover it. A table holding contact data needs its own policy (copy the
pattern in migration 010) and the lint check will say if its file forgets to name
who is asking.

## Known limits

- Restore and the backup job read and write as `system` (all rows); a restore
  run from the Settings page therefore needs no other login.
- Contact-count helpers that run for admins only (Users page, Team dashboard,
  the contact history) run as `system`; they are admin-only already.
- The check that a phone number or a group name is already taken runs as
  `system` on purpose, so a user cannot create a duplicate of a contact they
  cannot see.
