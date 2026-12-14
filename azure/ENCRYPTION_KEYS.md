# CREST CRM: encryption keys (TSK-38)

Personal data in the database (names, phones, messages, notes, ...) is
encrypted column by column with AES-256-GCM (`lib/encryption.ts`), and every
backup file is encrypted as a whole (`lib/backup-encryption.ts`). This page
covers the keys: where they live, how to set them up, rotate them and not lose
them.

**If the key is lost, the encrypted data cannot be recovered.** Read "Do not
lose the key" before encrypting anything.

## The settings

Both are ordinary settings in the server's `.env` (and in `.env.local` on a PC
that works against the same database).

| Setting | Value | Used for |
|---|---|---|
| `PII_ENCRYPTION_SECRET_KEY` | `v1:<secret>` | Encrypting/decrypting personal-data columns, and (derived from it) the lookup hashes `phone_hash` / `email_hash`. |
| `BACKUP_ENCRYPTION_SECRET_KEY` | `v1:<secret>` | Encrypting backup files (package 5): nightly, "Back up now", safety copies before a restore, downloads, and files uploaded for a restore. Must be different from the PII key. |

- `v1` is the key's version. It is stored with every encrypted value, so a
  newer key (`v2`) can be added later while old data stays readable.
- The secret must be **at least 32 characters** of real randomness. A shorter
  secret is only accepted for testing: the app warns about it in development
  and **refuses to start with it in production**, and the scripts refuse to
  encrypt data or register it.
- The app turns the secret into separate 256-bit keys (HKDF-SHA256): one for
  encrypting, one for the lookup hashes.

Generate a proper secret (prints a new random one; run it on the server or
any PC with OpenSSL, e.g. Git Bash):

```bash
echo "v1:$(openssl rand -base64 32)"
```

Never send a real key by email or chat. Put it straight into the `.env` files.

## Same key everywhere

The server and every PC whose `.env.local` points at the live database must
have **exactly the same** `PII_ENCRYPTION_SECRET_KEY` and
`BACKUP_ENCRYPTION_SECRET_KEY`. Data written with one key can't be read with
another.

The database stores only a **fingerprint** of each key (`encryption_keys`
table for the personal-data keys, `backup_encryption_keys` for the backup
keys; never the keys themselves). The app and the scripts refuse to start if their
key doesn't match, so a wrong key can never write data nobody can read.

## One-time setup

1. Put the proper key in the server `.env` and in `.env.local`.
2. Apply the table and columns, then register the key fingerprints (from the PC):
   ```bash
   node azure/run-sql.mjs azure/migrations/001_encryption.sql
   node azure/register-keys.mjs
   ```
   Registering ties the key id (`v1`) to that key in this database **for
   good**. Never register a placeholder key on the live database
   (`register-keys.mjs` refuses short keys unless `--allow-weak-key`, which is
   for test databases only).
3. Restart the app. Its log should say
   `[encryption] Keys loaded and verified (current key "v1").`

## Encrypting a phase of columns

Order matters: **code first, data second.** The app reads plain and encrypted
values alike, so deploy the package's code, then encrypt that phase's data.

```bash
node azure/encrypt-columns.mjs 1 --dry-run     # counts and checks, changes nothing
node azure/encrypt-columns.mjs 1 --hash-only   # fill phone_hash/email_hash only
node azure/encrypt-columns.mjs 1               # encrypt (needs a backup < 6 h old)
node azure/encrypt-columns.mjs 1 --verify-only # decrypt every value once to check
```

Run it on a copy of the database first. The script refuses if the key doesn't
match, the key is too short, a column has an unexpected type, a trigger fires
on those columns, or there is no backup from the last 6 hours
(Settings → Back up now).

### Phase 1 rollout (package 2), in this order

1. Proper key set up and registered (above), and the server log shows it verified.
2. `node azure/run-sql.mjs azure/migrations/002_encrypted_last_message.sql`
   (the "last message" trigger must handle encrypted text before any is written).
3. Deploy the package 2 code. From now on new names, phones, messages,
   broadcast texts, follow-up messages and portfolio analyses are written
   encrypted; old rows still read as before. The app **will not start without
   `PII_ENCRYPTION_SECRET_KEY`** (also on a development PC).
4. `node azure/encrypt-columns.mjs 1 --hash-only` (phone lookups by hash for old rows).
5. Settings → Back up now, then `node azure/encrypt-columns.mjs 1 --dry-run`
   and `node azure/encrypt-columns.mjs 1`. It ends with a full check
   (`--verify-only` repeats it any time).
6. Click through: contacts/investors list and search, a contact's chat, a
   received WhatsApp message (new and known number), sending a reply, a
   broadcast, unread list, groups, a portfolio analysis, follow-ups, export.

### Phase 2 rollout (package 3), after phase 1 is live

No migration (`email_hash` came with 001). Steps in
`azure/GO_LIVE_ENCRYPTION_PHASE2.md`: back up, deploy the package 3 code,
`node azure/encrypt-columns.mjs 2 --hash-only`, `--dry-run`, then
`node azure/encrypt-columns.mjs 2`. Columns: contact email (+ `email_hash`),
notes and WhatsApp summary, meeting notes, WhatsApp profile names, broadcast
recipient emails, login names (`crm_users.name`), the reminder email address.
Logins are created with `node azure/set-password.mjs`, which needs the key
(it stores the name encrypted).

### Phase 3 rollout (package 4), after phase 2 is live

Migration first: `node azure/run-sql.mjs azure/migrations/003_encrypted_tags.sql`
(adds `contacts.tag_hashes`; the "last message" trigger stops writing a plain
"Attachment"). Then the steps in `azure/GO_LIVE_ENCRYPTION_PHASE3.md`: back up,
deploy the package 4 code, `node azure/encrypt-columns.mjs 3 --hash-only`,
`--dry-run`, then `node azure/encrypt-columns.mjs 3`. Columns: contact company,
last-message preview, AI and manual score reasons, tags (each tag encrypted,
one `tag_hashes` entry per tag for the tag filters), portfolio update title,
file path and file name, WhatsApp media addresses. Rolling phase 3 back
(`3 --decrypt`) also empties `tag_hashes`, and is needed before deploying
older code (it does not read encrypted tags).

## Backup files (package 5)

- Every backup the CRM saves is encrypted: nightly and "Back up now"
  (`crest-crm-backup-YYYY-MM-DD.json.gz.enc`), the safety copy before a restore
  (`...-before-restore-HHMMSS.json.gz.enc`), the "Full backup" download on My
  Profile, and a file uploaded for a restore (encrypted before it is stored).
- File layout: `CRESTBK1`, the key id, a random IV, the GCM tag, then the
  gzipped JSON encrypted with AES-256-GCM (`lib/backup-encryption.ts`).
  Changing any byte, or the key id, makes the file unreadable rather than
  silently wrong.
- Restore (My Profile) reads encrypted backups and, for backups made before
  package 5, plain `.json.gz` / `.json`. Old plain backups are marked "(not
  encrypted)" in the list and age out with the 30-day cleanup.
- The app **will not start without `BACKUP_ENCRYPTION_SECRET_KEY`**, or with a
  backup key that does not match its registered fingerprint
  (`backup_encryption_keys`, migration 005).
- To read a backup outside the CRM (emergency, or to look inside one):
  ```bash
  node azure/decrypt-backup.mjs crest-crm-backup-2026-11-27.json.gz.enc          # -> .json.gz
  node azure/decrypt-backup.mjs crest-crm-backup-2026-11-27.json.gz.enc --json   # -> .json
  ```
  It needs the backup key in `.env.local` and touches no database. The result
  is readable CRM data (personal-data columns stay encrypted with the PII key):
  keep it safe and delete it when done.
- **Rotating the backup key:** `BACKUP_ENCRYPTION_SECRET_KEY=v2:<new>,v1:<old>`
  (newest first), `node azure/register-keys.mjs` (registers backup key `v2`),
  restart. New backups use `v2`, old ones still read. After 30 days no kept
  backup needs `v1`: then remove it from the setting and delete the `v1` row
  from `backup_encryption_keys` **with the owner login** (`crm_app` may only
  read and add key rows, migration 012) (the app refuses to start while a
  registered backup key is missing from the setting). Keep the old secret in
  the offline copy for as long as you keep any downloaded backup made with it.

## Rotating the key

1. Generate a new secret and put the new key **first**, keeping the old one:
   `PII_ENCRYPTION_SECRET_KEY=v2:<new secret>,v1:<old secret>`
   (same value on the server and in `.env.local`).
2. `node azure/register-keys.mjs` (registers `v2`).
3. Restart the app. New values use `v2`; old `v1` values still read.
4. Keep `v1` in the list. It is also the source of the lookup-hash key (the
   **last** key in the list always is), so removing it would break phone and
   email lookups and is refused at start-up.

## Do not lose the key

- Keep an **offline copy** of both settings somewhere separate from the server
  (e.g. printed and stored in the office safe, or a company password manager
  with restricted access). Update it after every rotation.
- The server `.env` is the only other copy. Include it in whatever protects the
  server (VM backups/snapshots), with restricted access.
- Database backups are only useful together with the keys from the same time:
  the backup key to open the file, and the PII key for the personal data in it.
