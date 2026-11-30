# Go-live: activity log (TSK-38 package 8)

What goes live:

1. **A record of who did what** (`activity_log` table, migration 007). Recorded:
   sign-ins (done, wrong password, unknown email, wrong code, locked out),
   sign-in codes emailed, sign-outs, password changes, the password check
   before a restore, logins added / reset / removed with `set-password.mjs` and
   `delete-user.mjs`, backups (Back up now and nightly), backup downloads and
   uploads, restores, contact exports, contact deletes, imports, bulk tag
   changes, updates from file, moves to a section, broadcasts sent, scheduled
   and deleted, and settings changes.
2. **Personal details stay encrypted.** The details of each entry and the IP
   address are stored encrypted with the PII key; a keyed hash of the address
   lets entries from the same address be grouped. Message text is never copied
   into the log.
3. **Entries can't be changed.** A database trigger refuses every update,
   delete and truncate on the table. (Only the retention job of package 11 will
   be able to remove old entries.)
4. **Security log page:** My Profile → Security & Session → Security log
   (`/security-log`). Newest first, 50 per page, filters for event, person,
   result and dates. Every login can see it for now; once roles arrive (admin
   hierarchy, step 1) it becomes super admin only.
5. **Backups include the log, restores never replace it.** A restore leaves the
   log as it is (it records the restore itself).

A failed log write never blocks a sign-in (it goes to the server log as
`[activity] could not log ...`). A contact delete or a password change is
cancelled if its entry can't be written.

## Before the deploy (Aditya)

1. My Profile → **Back up now**.
2. Apply the migration (it works with the code that is live now, which ignores
   the table):

   ```
   node azure/run-sql.mjs azure/migrations/007_activity_log.sql
   ```

   Type `crest_crm` when asked. Safe to run twice.

## Deploy (Sharath)

Deploy the merged `master` as usual. No new settings.

## After the deploy (Aditya)

1. Sign out and sign in again (password + code).
2. My Profile → Security & Session → **Security log**: the sign-in and the
   emailed code are listed, with your address under "From".
3. Optional: Back up now, then check "Backup made" appears.

## Rollback

Redeploy the previous commit. The table can stay (the older code ignores it).
Nothing else changes.

## Tested (30 Nov 2026, local copy, throwaway test login removed afterwards)

Migration applied twice without errors; `azure/schema.sql` builds a fresh
database; update, delete and truncate on the table are refused, the retention
switch allows a delete. Through the app: login added and password reset by the
script, wrong password, code emailed, wrong code, sign-in, contacts export and
a contact delete all listed on the Security log page with the right person,
details and address; event filter works; details and address stored as
`enc:v1:` ciphertext. With the table made unreachable: a contact delete was
cancelled (contact unchanged), while sign-out and sign-in still worked. A fresh
backup contains the log (still encrypted); a restore dry run left the log
untouched. Removing the login with `delete-user.mjs` was logged. `tsc`, `eslint`
and `npm run build` pass.

Second round (same day, new throwaway login and test contacts, all removed
afterwards; WhatsApp, email and storage off locally): Back up now (logged as
failed, storage off), full backup download, settings save, import from a file,
update from file, bulk tag change, move to a section, broadcast scheduled,
sent (to two made-up numbers, nobody reached) and cancelled, change password
with a wrong current password (logged as refused) and then the real change,
and the sign-out that follows. Every one appeared once, with the right person,
and its details stored as ciphertext.

Not tested locally: a real restore run (needs backup storage). Its log entry
uses the same helper as Back up now.
