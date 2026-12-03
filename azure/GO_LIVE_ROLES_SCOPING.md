# Go-live: users see only their contacts (admin hierarchy, step 3)

What goes live (no database change: everything it needs came with migration
008 in step 1):

1. **A user sees only the contacts they may see:** contacts they added
   themselves, plus contacts given to them directly, through a section, a
   group or a tag (`user_access_grants`; the screens to give access come in
   step 4). Super admins and admins see every contact, as before.
2. **Everywhere a user looks:** Contacts and Investors lists and their search
   (the browser search list only ever receives the user's contacts), section tab
   counts, the Dashboard, Follow-ups, Unread Messages, the sidebar unread badge,
   the notification bell, the Groups page (only groups given to the user, with
   only their visible members), the chat's "new message" check, and opening
   WhatsApp files and portfolio files.
3. **A hidden contact is "not found":** opening it by its address shows "Page not
   found"; every action on it (notes, follow-ups, chat, files, tags, score, AI)
   answers "The contact could not be found." Adding a contact whose number is
   already in the CRM tells a user only "This number is already in the CRM. Ask an
   admin to give you access to it." (never the name or section).
4. **Users don't see:** messages from unsaved numbers (admins and up), sent
   broadcasts in the bell.
5. **Groups page for users is view-only:** "The groups given to you", no Add
   Group, no selecting, editing, deleting or changing members; opening a group
   shows its name and visible members with only a Close button.
6. **Sign-out forgets the contact lists kept in the browser tab,** so the next
   person on that computer never sees the previous person's list.
7. **A guard for future code:** `npm run lint` now also runs
   `scripts/check-contact-scope.mjs`, which fails if a file reads contact data
   without limiting it to what the person may see (or a comment saying why it
   doesn't need to).

**Real user logins can be created once this is live** (with
`azure/set-password.mjs`; the Users page comes in step 4). Until step 4, access is
given only in the database, so a new user sees just the contacts they add.

## Before the deploy

Nothing to run (migration 008 must already be applied).

## Deploy (Sharath)

Deploy the merged `master` as usual. No new settings.

## After the deploy (Aditya)

1. As super admin: Contacts, Investors, Dashboard and Unread look exactly as before.
2. Optional: create a test user, sign in as them: Contacts is empty; add one
   contact: only that one shows. Remove the test user afterwards.

## Rollback

Redeploy the previous commit. Nothing in the database changes.

## Tested (1 Dec 2026, local copy, temporary login removed afterwards)

Through the same helpers the pages use: an admin sees all 3,099 contacts; a user
with nothing given sees 0, can't open any contact, section tabs show 0, no unread
badges; given the Nixon section, sees exactly its 1,535 contacts, can open one of
them but not one outside it, the bulk filter keeps only the visible id; given a tag
as well, sees 1,535 + 322. The browser search list query for that user runs in
10 ms. `tsc`, `npm run lint` (with the new scope check) and `npm run build` pass.

In the browser, signed in as a temporary user given the Nixon section: the
browser search list holds exactly 1,535 contacts (1 investor), the Contacts page
and Dashboard show 1,535, the section tabs Girish 0 / Nixon 1,535, Groups and
Unread Messages are empty; the address of a contact outside Nixon shows "Page not
found"; adding a contact with that contact's number shows the generic message
above. As the user, the Groups page showed no Add Group button (it used to open a panel
saying "Unauthorized"), and a group given to the user opened read-only. Other
admin-only buttons (Delete, Import, ...) still show for users on the Contacts page
and are refused by the server; they are hidden in step 4.
