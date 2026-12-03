# Go-live: Users & access screens (admin hierarchy, step 4)

What goes live (no database change: everything it needs came with migration
008 in step 1):

1. **Users page** (`/users`, sidebar link for admins and super admins):
   - every login with its role, status, last sign-in, last activity, WhatsApp
     messages sent in the last 7 days, and (for users) how many contacts they can
     see and what they were given;
   - **super admins** can: add a login (email, optional name, role, temporary
     password), change a role (also to or from super admin), reset a password
     (temporary again), sign a login out everywhere, switch a login off or back on;
   - **admins** see the list read-only and can open a user's Access page.
2. **Rules the server enforces:** nobody changes their own role, switches
   themselves off or resets their own password there (My Profile is for that);
   there is always at least one active super admin; logins are switched off,
   never deleted (their name stays on everything they did); switching a login off
   ends its sessions within seconds and removes its access; making a user an admin
   removes their access list (admins see everything).
3. **Temporary passwords:** a new login, or one whose password was reset, must
   choose its own password first: every page leads to My Profile, which opens the
   Change password box, until they do.
4. **Access page** (`/users/<id>/access`, admins and super admins, for logins with
   the User role): what they were given, in tabs (Sections, Groups, Tags, Single
   contacts) with who gave it and when, add and remove; "Can see N contacts" with
   the reason for each; copy everything from another user.
5. **Giving access where you work** (admins and super admins):
   - Contacts list: select contacts, **Give access…**, pick users;
   - a section's tab: **Give <section> to a user…**;
   - a group's details: **Give to a user…**;
   - a contact's page: **Access** card (which users can see it and why; give or
     remove direct access).
6. **Buttons users no longer see** (they were refused by the server already):
   Import, Update from file, Export, select boxes and bulk actions on Contacts,
   Manage sections, the contact's Section field, Delete Contact, Add to group.
7. **Security log:** new entries "Role changed", "Login switched off / on",
   "Signed out everywhere", "Password reset", "Access given", "Access removed",
   "Access copied from another user"; new filter group "Access given or removed".
8. **Backups** now include who was given what (`user_access_grants`). A restore
   puts it back, skipping entries for logins that no longer exist, are switched
   off or are no longer users. Restoring a
   backup made before this release empties the access lists (as it does for any
   table the backup lacks).

## Before the deploy

Nothing to run (migration 008 must already be applied).

## Deploy (Sharath)

Deploy the merged `master` as usual. No new settings.

## After the deploy (Aditya)

1. As super admin: the sidebar shows **Users**; the list shows every login.
2. Add a test user with the Users page (role User). Copy the details shown.
3. On its Access page give one section; check "Can see N contacts" matches that
   section's tab count on Contacts.
4. In a private browser window, sign in as the test user: you land on My Profile
   and must choose a password; then sign in again; Contacts shows only that section,
   with no Import / Export / Delete buttons.
5. Back as super admin: switch the test user off (it is signed out within seconds).
   It stays in the list as "Switched off" (logins are never deleted from the page;
   `azure/delete-user.mjs` removes one for good if needed).

## Rollback

Redeploy the previous commit. Nothing in the database changes (logins added or
changed meanwhile stay as they are; access given stays in `user_access_grants`).
