# Go-live: retention and erasure (VAPT package 11)

What it does:
- **Nightly job** (`lib/retention.ts`, `/api/retention/trigger`): items deleted more than 30 days ago are removed for good. Deleted contacts are erased with everything about them; deleted messages, notes, follow-ups, portfolio updates, broadcasts, templates and groups are removed. Activity log entries past their period go: "contact opened" after 6 months, security events after 2 years, the rest after 1 year. Each run is in the Security log as "Old data removed (nightly)".
- **Erase permanently** (contact page, super admins only, name + password to confirm): removes the contact, chats (also unlinked messages from their number), notes, follow-ups, portfolio updates, group links, access grants, broadcast recipient rows, received WhatsApp files and the contact's upload folders. Activity log entries stay, with their details emptied. A restore from an older backup erases them again straight after.
- Live data has no age limit.

## Steps (in this order)

1. **Migration** (before the deploy; the older code ignores it):
   ```
   node azure/run-sql.mjs azure/migrations/011_retention.sql
   ```
   Type `crest_crm` when asked. Safe to run twice.
2. **Deploy** the code.
3. **Cron line** (Sharath), next to the backup line, in the crontab with `CRON_TZ=Asia/Kolkata`:
   ```
   30 3 * * *   curl -fsS -X POST -H "Authorization: Bearer $SCHEDULER_SECRET" http://localhost:3002/api/retention/trigger   >/dev/null
   ```
4. **Check** the next morning: Security log shows "Old data removed (nightly)" with outcome success. The first run removes everything deleted more than 30 days ago, all at once.

## Rollback

Remove the cron line and deploy the older code. Migration 011 can stay (nothing uses it then). What the job already removed can only come back from a backup (30 days).
