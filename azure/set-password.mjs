// Creates a login (or changes that email's password) in crm_users.
// Run it yourself in a terminal:  node azure/set-password.mjs   (add --local for the local test copy)
// It asks for the email and the password (hidden while typing) and stores only a
// bcrypt hash. An email that already exists keeps its id and only gets a new password;
// a new email gets a new account (the first one ever created takes CRM_OWNER_ID as its id).
// The name is stored encrypted (TSK-38 phase 2), so it needs PII_ENCRYPTION_SECRET_KEY.
// A new login also asks for its role (super_admin, admin or user; migration 008).
// The very first login is always a super admin. An existing login keeps its role
// (change roles on the Users page once it exists).
import crypto from "node:crypto";
import readline from "node:readline";
import bcrypt from "bcryptjs";
import { encryptField, setKeyring } from "../lib/encryption.ts";
import { KEY_SETTING, loadKeyring, verifyKeyFingerprints } from "../lib/keys.ts";
import { withScriptActivity } from "./lib/script-activity.mjs";
import { connect, loadEnv, run } from "./lib/script-env.mjs";

// One reader for every question, so answers that arrive together (pasted or
// piped) are not lost between questions. Hidden answers are not echoed.
const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: process.stdin.isTTY });
const lines = rl[Symbol.asyncIterator]();
let hiding = false;
const writeToOutput = rl._writeToOutput.bind(rl);
rl._writeToOutput = (text) => {
  if (!hiding) writeToOutput(text);
};

async function ask(question, { hidden = false } = {}) {
  process.stdout.write(question);
  hiding = hidden;
  const { value, done } = await lines.next();
  hiding = false;
  if (hidden) process.stdout.write("\n");
  if (done) throw new Error("No answer was given.");
  return value;
}

run(async () => {
  loadEnv();
  const keyring = await loadKeyring(process.env);
  if (!keyring) throw new Error(`${KEY_SETTING} is not set (in .env.local); it is needed to store the name.`);
  const ownerId = process.env.CRM_OWNER_ID?.toLowerCase();

  const { client, label } = await connect();
  try {
    console.log(`Database: ${label}`);
    await verifyKeyFingerprints(keyring, (sql, params) => client.query(sql, params));
    setKeyring(keyring);

    const email = (await ask("Email: ")).trim().toLowerCase();
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw new Error("That does not look like an email address.");
    const name = (await ask("Name shown in the CRM (optional, press Enter to skip): ")).trim() || null;
    const password = await ask("New password (hidden): ", { hidden: true });
    if (password.length < 12) throw new Error("Use at least 12 characters.");
    if ((await ask("Type it again (hidden): ", { hidden: true })) !== password) {
      throw new Error("The two passwords do not match.");
    }
    const hash = await bcrypt.hash(password, 12);

    // Roles exist once migration 008 is applied.
    const hasRoles =
      (await client.query(
        "select 1 from information_schema.columns where table_schema = 'public' and table_name = 'crm_users' and column_name = 'role'",
      )).rowCount > 0;
    const isNew = (await client.query("select 1 from public.crm_users where email = $1", [email])).rowCount === 0;
    let role = null;
    if (hasRoles && isNew) {
      const anySuperAdmin =
        (await client.query("select 1 from public.crm_users where role = 'super_admin' and status = 'active'")).rowCount > 0;
      if (!anySuperAdmin) {
        role = "super_admin";
        console.log("This is the first login, so it becomes a super admin.");
      } else {
        role = (await ask("Role (super_admin, admin or user) [user]: ")).trim().toLowerCase() || "user";
        if (!["super_admin", "admin", "user"].includes(role)) throw new Error("The role must be super_admin, admin or user.");
      }
    }

    // The change and its activity-log entry are saved together.
    let message = "";
    await withScriptActivity(client, "set-password.mjs", async () => {
      const existing = (await client.query("select id from public.crm_users where email = $1", [email])).rows[0];
      if (existing) {
        await client.query(
          `update public.crm_users
              set name = coalesce($2, name), password_hash = $3, password_updated_at = now()
            where id = $1`,
          [existing.id, encryptField(name), hash],
        );
        message = `Password changed for ${email}.`;
        return { action: "user.password_reset", userId: existing.id };
      }
      // The very first login takes the owner's id (if set and unused); every other one gets a new id.
      const ownerTaken = ownerId
        ? (await client.query("select 1 from public.crm_users where id = $1", [ownerId])).rowCount > 0
        : true;
      const id = ownerId && !ownerTaken ? ownerId : crypto.randomUUID();
      if (role) {
        await client.query(
          "insert into public.crm_users (id, email, name, password_hash, role) values ($1, $2, $3, $4, $5)",
          [id, email, encryptField(name), hash, role],
        );
      } else {
        await client.query("insert into public.crm_users (id, email, name, password_hash) values ($1, $2, $3, $4)", [
          id,
          email,
          encryptField(name),
          hash,
        ]);
      }
      message = `Login created for ${email}${role ? ` (${role})` : ""}. It can sign in now.`;
      return { action: "user.create", userId: id };
    });
    console.log(message);
  } finally {
    rl.close();
    await client.end();
  }
});
