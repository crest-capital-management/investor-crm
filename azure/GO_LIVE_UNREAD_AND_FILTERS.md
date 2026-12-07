# Go-live: unread per person, "Visible to" filter, Give access on Investors (admin hierarchy, step 4 loose ends)

What goes live:

1. **Unread is per person.** Until now one person reading a conversation cleared
   it for everyone. Now each login has its own read time per contact. What had
   already been read before this release stays read for everyone (the old
   `contacts.last_read_at` is the starting point); from then on each person's
   reading counts only for them. A new inbound message is unread for everyone
   again, and a reply by anyone still clears the conversation for everyone
   (it is answered). The 10:00 reminder email counts conversations **nobody**
   has read.
2. **Contacts list, admins and super admins:** a dropdown "Visible to: anyone /
   Not visible to any user / Visible to: <user>". "Not visible to any user"
   lists contacts no active user can see yet (a quick way to find contacts that
   still need giving out).
3. **Investors list, admins and super admins:** select boxes and **Give access…**
   (same dialog as on Contacts).

## Before the deploy (Sharath)

Apply the database change with the current login:
`node azure/run-sql.mjs azure/migrations/009_per_user_unread.sql`
It is safe to run twice, and the old code keeps working with it (the old
zero-argument call still answers "unread by everyone").

## Deploy

Deploy the merged `master` as usual. No new settings.

## After the deploy (Aditya)

1. Open Unread Messages as yourself; open one conversation; it leaves your list.
2. Sign in as a second login: the same conversation is still unread for them.
3. Contacts → "Visible to": pick a user; the list shows only what they can see
   (same number as "Can see N contacts" on their Access page). "Not visible to
   any user" shows the contacts nobody has been given.
4. Investors: tick two investors → **Give access…** appears (admins only).
