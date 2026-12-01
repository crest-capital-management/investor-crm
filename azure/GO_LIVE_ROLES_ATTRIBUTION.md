# Go-live: who did what (admin hierarchy, step 2)

What goes live (no database change: the columns came with migration 008 in
step 1):

1. **The CRM records who did what.** From now on it saves who added each
   contact, meeting note, follow-up (and who completed it), portfolio update,
   group, section, template and broadcast, and who sent each WhatsApp message
   (a person, a broadcast or the automatic reply). Older items show
   "Before tracking".
2. **On the contact page:**
   - "Added by Rahul Sharma (User)" under each meeting note, follow-up and
     portfolio update; "Done by …" on completed follow-ups.
   - "Sent by …", "Broadcast" or "Auto-reply" on each message we send in the
     WhatsApp chat.
   - A **History** card (admins and super admins only): the latest 30 things
     done on that contact (opened, edited with which fields, notes, follow-ups,
     messages, tags, score).
3. **Users change only their own items.** A user can edit or delete only the
   meeting notes they wrote, and delete only the follow-ups and portfolio
   updates they added. Admins and super admins can change all of them. Items
   from before tracking: admins and super admins only. The buttons are hidden
   for items a user can't change, and the server refuses it anyway ("You can
   only change or delete items you added yourself").
4. **More in the Security log:** contact added / edited (old and new values,
   stored encrypted) / opened (at most once every 15 minutes per person and
   contact), tags changed, score set, meeting notes, follow-ups, portfolio
   updates, WhatsApp messages sent from the CRM, groups, sections, templates
   and broadcast drafts. New filters for these on the Security log page.

## Before the deploy

Nothing to run. (Migration 008 from step 1 must already be applied.)

## Deploy (Sharath)

Deploy the merged `master` as usual. No new settings.

## After the deploy (Aditya)

1. Open a test contact (your own number) and add a meeting note: it shows
   "Added by <your name> (Super admin)", and the History card lists it.
2. Send yourself a WhatsApp message from the CRM: it shows "Sent by <your name>".

## Rollback

Redeploy the previous commit. The recorded values stay in the database and are
simply not shown by the older code.

## Tested (1 Dec 2026, local copy, temporary logins and test data removed afterwards)

With a temporary admin and user: the admin's meeting note shows "Added by Temp
Admin (Admin)"; editing the contact's company appears in History as "contact
edited · changed: company"; History lists the note and the contact being
opened. The user does not see the History card; sees the admin's note without
an edit/delete menu; sees their own note with it. After the user's note was
reassigned to the admin in the database, deleting it from the still-open page
was refused with the message above and the note stayed. Outgoing messages show
"Sent by Temp Admin" and "Broadcast" (inserted directly: WhatsApp sending is
off locally). Every action was logged with the actor's role. `tsc`, `eslint`
and `npm run build` pass.

Not clicked through locally: follow-up and portfolio delete by a user (same
rule and helper as meeting notes), real WhatsApp sends (sending is off
locally; check on live with your own number).
