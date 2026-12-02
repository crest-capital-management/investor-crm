// Guard for the admin hierarchy (step 3): a user may only see the contacts given
// to them, so every file that reads contact data must say how it limits it.
//
// Run:  node scripts/check-contact-scope.mjs   (also part of `npm run lint`)
//
// A file under app/ or lib/ whose SQL touches contacts, interactions, follow_ups,
// whatsapp_messages, portfolio_updates or contact_groups must either
//   - use the helpers in lib/access.ts (contactScope, canSeeContact,
//     filterVisibleContactIds, groupScope), or
//   - carry one comment saying why it doesn't need them:
//       // scope: admin-only        only admins and super admins reach this code
//       // scope: system            no signed-in person (webhook, scheduled jobs, backups)
//       // scope: checked-by-caller every caller checks visibility first
// Otherwise the check fails and names the file, so a new query can't skip the
// filter by accident. It checks files, not single queries: read the whole file
// when you add the comment.
import fs from "node:fs";
import path from "node:path";

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1")), "..");
const TABLES = /\b(?:from|join|update|into)\s+(?:public\.)?(contacts|interactions|follow_ups|whatsapp_messages|portfolio_updates|contact_groups)\b/i;
const HELPERS = /\b(contactScope|canSeeContact|filterVisibleContactIds|groupScope)\(/;
const MARKER = /\/\/\s*scope:\s*(admin-only|system|checked-by-caller)\b/;
// The helpers themselves.
const SKIP = new Set(["lib/access.ts"]);

function* files(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) yield* files(full);
    else if (/\.(ts|tsx)$/.test(entry.name)) yield full;
  }
}

const problems = [];
for (const dir of ["app", "lib"]) {
  for (const file of files(path.join(root, dir))) {
    const rel = path.relative(root, file).replace(/\\/g, "/");
    if (SKIP.has(rel)) continue;
    const text = fs.readFileSync(file, "utf8");
    if (!TABLES.test(text)) continue;
    if (HELPERS.test(text) || MARKER.test(text)) continue;
    problems.push(rel);
  }
}

if (problems.length) {
  console.error("These files read contact data without limiting it to what the person may see:");
  for (const rel of problems) console.error(`  ${rel}`);
  console.error(
    '\nUse lib/access.ts (contactScope / canSeeContact), or add a comment "// scope: admin-only", "// scope: system" or "// scope: checked-by-caller" saying why it is not needed.',
  );
  process.exit(1);
}
console.log("Contact scope check: every file that reads contact data limits it or says why not.");
