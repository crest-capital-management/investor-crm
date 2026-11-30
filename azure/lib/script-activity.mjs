// Records what the login scripts do in the activity log (TSK-38 package 8,
// azure/migrations/007_activity_log.sql), the same table the app writes to.
// No personal data: the account id, the action and which script ran it.
// Before migration 007 is applied the table doesn't exist and nothing is logged.

/**
 * Runs `change` and its log entry in one transaction, so a login is never
 * added, reset or removed without a record of it (once the table exists).
 */
export async function withScriptActivity(client, script, change) {
  await client.query("begin");
  try {
    const entry = await change();
    const { rows } = await client.query("select to_regclass('public.activity_log') is not null as present");
    if (entry && rows[0].present) {
      await client.query(
        `insert into public.activity_log (actor_id, action, entity_type, entity_id, user_agent)
         values (null, $1, 'user', $2, $3)`,
        [entry.action, entry.userId, `script: ${script}`],
      );
    }
    await client.query("commit");
  } catch (err) {
    await client.query("rollback").catch(() => undefined);
    throw err;
  }
}
