# Go-live: roles foundation (admin hierarchy, step 1)

What goes live:

1. **Three roles on logins:** super admin, admin and user (`crm_users.role`),
   plus an active / switched-off status (`crm_users.status`). **Every login that
   exists today becomes a super admin**, so nobody loses anything.
2. **The role is checked on every request** (read from the database, at most
   10 seconds old). A role change or a switched-off login takes effect within
   about 10 seconds, without signing in again. A switched-off login is signed
   out and can't sign in ("This login has been switched off").
3. **What each role may do** (`lib/permissions.ts`):
   - Super admin only: Settings, backups (make, download, upload, restore),
     the Security log, the test reminder email.
   - Admin and up: broadcasts, templates, export contacts, delete contacts,
     import and update from file, bulk tag changes, moving to a section,
     creating / changing / deleting groups and sections.
   - Everyone signed in: everything else.
   Pages a role may not use show "Page not found"; actions answer
   "Unauthorized".
4. **Role badge** on My Profile; the Settings button there shows only for
   super admins. Users don't see Broadcasts and Templates in the sidebar.
5. **Groundwork for later steps, not used yet:** the access grants table
   (`user_access_grants`), the "who can see what" function
   (`visible_contact_ids`), and "who did it" columns (`created_by`, `sent_by`,
   ...). The Security log now records each person's role at the time.
6. `azure/set-password.mjs` asks for the role of a **new** login (super_admin,
   admin or user; the very first login is always a super admin). An existing
   login keeps its role. `azure/delete-user.mjs` refuses to remove the last
   super admin.

**Do not create real admin or user logins yet.** Until contact filtering
(step 3) is live, a user would still see every contact.

## Before the deploy (Aditya)

1. Settings → **Back up now**.
2. Apply the migration (works with the code that is live now, which ignores
   the new columns):

   ```
   node azure/run-sql.mjs azure/migrations/008_roles_and_access.sql
   ```

   Type `crest_crm` when asked. Safe to run twice: logins are made super admin
   only the first time.

**The migration must be applied before the deploy:** the new code reads the
role and status on every request; without them nobody can sign in.

## Deploy (Sharath)

Deploy the merged `master` as usual. No new settings.

## After the deploy (Aditya)

1. Sign in (you stay signed in if you already were).
2. My Profile shows a **Super admin** badge and the Settings button.
3. Settings and the Security log open as before.

## Rollback

Redeploy the previous commit. The new columns and table can stay; the older
code ignores them.

## Tested (1 Dec 2026, local copy, test logins and data removed afterwards)

Migration applied twice: the two existing logins became super admins, nothing
changed the second time; `azure/schema.sql` builds a fresh database. The "who
can see what" function, with a test user (rolled back): sees nothing at first,
then their own contact, then contacts given directly, through a section, a
tag and a group, never others; a contact moved into or out of a given section
appears and disappears; a deleted contact never shows; removing a grant hides
its contacts; duplicate grants and grants with two targets are refused.

In the app, with test logins made by `set-password.mjs` (role asked and
stored): an admin sees "Page not found" on Settings and the Security log, gets
404 for the backup download, can open broadcasts, templates and export, sees
an Admin badge, no Settings button and no test reminder button. Changing that
login to user in the database (no new sign-in): the badge became User within
seconds, broadcasts and templates show "Page not found", contact export 404,
contacts still open, and deleting a contact was refused (contact unchanged).
Switching the login off ended its open session within seconds and the next
sign-in showed the switched-off message (logged as "Sign-in refused (login
switched off)"). A super admin opens Settings, the Security log and the
backup download. The log records each person's role. `tsc`, `eslint` and
`npm run build` pass.
