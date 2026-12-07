import { Pool, types, type CustomTypesConfig, type PoolClient, type QueryResultRow } from "pg";
import { decryptField, isEncrypted } from "@/lib/encryption";

/**
 * Direct PostgreSQL access (Azure Database for PostgreSQL). Replaces the
 * supabase-js table queries.
 *
 * Results keep the shapes the app got from Supabase's REST layer, so the rest
 * of the code doesn't change: dates and timestamps come back as strings, and
 * bigint / numeric come back as numbers. jsonb and text[] are parsed by pg.
 *
 * Encrypted columns (lib/encryption.ts) are decrypted here, on read: every
 * text/varchar value (and each element of a text[]) in the "enc:v1:..." format is decrypted before the app
 * sees it, so queries, joins and SQL functions read them unchanged. Writes
 * must still call encryptField. Values inside json/jsonb results (json_agg,
 * row_to_json) are NOT decrypted; decrypt those where they are built.
 * Backups use rawQuery so they keep the ciphertext.
 */

// date -> "YYYY-MM-DD" (pg would otherwise build a Date at local midnight and shift the day).
types.setTypeParser(types.builtins.DATE, (value) => value);
// timestamptz / timestamp -> ISO string.
types.setTypeParser(types.builtins.TIMESTAMPTZ, (value) => new Date(value).toISOString());
types.setTypeParser(types.builtins.TIMESTAMP, (value) => new Date(`${value}Z`).toISOString());
// bigint (count(*), size_bytes, unread_count) and numeric -> number.
types.setTypeParser(types.builtins.INT8, (value) => Number(value));
types.setTypeParser(types.builtins.NUMERIC, (value) => Number(value));

/** text / varchar values: decrypted when they are in the encrypted format. */
function readText(value: string): string {
  return isEncrypted(value) ? decryptField(value)! : value;
}

// text[] / varchar[] (contacts.tags): each element is decrypted the same way.
const TEXT_ARRAY_OIDS = new Set([1009, 1015]);

function readTextArray(oid: number) {
  const parseArray = types.getTypeParser(oid, "text") as (value: string) => Array<string | null>;
  return (value: string) => parseArray(value).map((item) => (item == null ? item : readText(item)));
}

const decryptingTypes: CustomTypesConfig = {
  getTypeParser: ((oid: number, format?: "text" | "binary") => {
    if (oid === types.builtins.TEXT || oid === types.builtins.VARCHAR || oid === types.builtins.BPCHAR) {
      return readText;
    }
    if (TEXT_ARRAY_OIDS.has(oid) && format !== "binary") return readTextArray(oid);
    return types.getTypeParser(oid, format);
  }) as CustomTypesConfig["getTypeParser"],
};

/** The same parsers without decryption, for backups. */
const rawTypes: CustomTypesConfig = { getTypeParser: types.getTypeParser as CustomTypesConfig["getTypeParser"] };

function createPool(): Pool {
  const raw = process.env.AZURE_CONNECTION_STRING ?? process.env.DATABASE_URL;
  if (!raw) throw new Error("AZURE_CONNECTION_STRING is not configured.");

  // Accept driver-style schemes such as "postgresql+asyncpg://" (pg only needs "postgresql://").
  const normalised = raw.trim().replace(/^postgres(?:ql)?(?:\+\w+)?:\/\//i, "postgresql://");

  // The ssl setting below decides the encryption, so drop sslmode from the URL to avoid two sources of truth.
  const url = new URL(normalised);
  const sslMode = url.searchParams.get("sslmode");
  url.searchParams.delete("sslmode");
  const isLocal = ["localhost", "127.0.0.1", "::1"].includes(url.hostname);
  const useSsl = sslMode ? sslMode !== "disable" : !isLocal;

  const pool = new Pool({
    connectionString: url.toString(),
    // Azure requires TLS. DATABASE_SSL_NO_VERIFY=1 skips certificate checks (only for a self-signed test server).
    ssl: useSsl ? { rejectUnauthorized: process.env.DATABASE_SSL_NO_VERIFY !== "1" } : undefined,
    max: Number(process.env.DATABASE_POOL_MAX ?? 10),
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 10_000,
    statement_timeout: 60_000,
    types: decryptingTypes,
  });
  // An idle client dropping (e.g. a database restart) must not crash the server.
  pool.on("error", (error) => console.error("[db] idle client error:", error.message));
  return pool;
}

// One pool per server process, kept across hot reloads in development.
const globalForDb = globalThis as unknown as { __crmPool?: Pool };

function getPool(): Pool {
  globalForDb.__crmPool ??= createPool();
  return globalForDb.__crmPool;
}

type Params = readonly unknown[];

/** The query helpers, shared by the pool and by a transaction. */
export interface Queryable {
  /** All rows. */
  query<T extends QueryResultRow = QueryResultRow>(text: string, params?: Params): Promise<T[]>;
  /** The only row; throws if there isn't exactly one. */
  one<T extends QueryResultRow = QueryResultRow>(text: string, params?: Params): Promise<T>;
  /** The first row, or null when there is none. */
  maybeOne<T extends QueryResultRow = QueryResultRow>(text: string, params?: Params): Promise<T | null>;
  /** Runs a statement and returns how many rows it changed. */
  execute(text: string, params?: Params): Promise<number>;
}

function queryable(run: (text: string, params?: Params) => Promise<{ rows: QueryResultRow[]; rowCount: number | null }>): Queryable {
  return {
    async query<T extends QueryResultRow>(text: string, params?: Params) {
      return (await run(text, params)).rows as T[];
    },
    async one<T extends QueryResultRow>(text: string, params?: Params) {
      const { rows } = await run(text, params);
      if (rows.length !== 1) throw new Error(`Expected one row but got ${rows.length}.`);
      return rows[0] as T;
    },
    async maybeOne<T extends QueryResultRow>(text: string, params?: Params) {
      const { rows } = await run(text, params);
      return (rows[0] as T | undefined) ?? null;
    },
    async execute(text: string, params?: Params) {
      return (await run(text, params)).rowCount ?? 0;
    },
  };
}

export interface Db extends Queryable {
  /** Runs `fn` in one transaction: all of its statements are saved together, or none are. */
  tx<T>(fn: (tx: Queryable) => Promise<T>): Promise<T>;
  /** All rows, with encrypted values left encrypted (backups only). */
  rawQuery<T extends QueryResultRow = QueryResultRow>(text: string, params?: Params): Promise<T[]>;
}

export const db: Db = {
  ...queryable((text, params) => getPool().query(text, params as unknown[])),
  async tx<T>(fn: (tx: Queryable) => Promise<T>): Promise<T> {
    const client: PoolClient = await getPool().connect();
    try {
      await client.query("begin");
      const result = await fn(queryable((text, params) => client.query(text, params as unknown[])));
      await client.query("commit");
      return result;
    } catch (error) {
      await client.query("rollback").catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  },
  async rawQuery<T extends QueryResultRow>(text: string, params?: Params) {
    // Backups read every row, so they run as "system" (see dbAs).
    const client = await getPool().connect();
    try {
      await client.query("begin");
      await client.query(actorStatement("system"));
      const { rows } = await client.query<T>({ text, values: params as unknown[], types: rawTypes });
      await client.query("commit");
      return rows;
    } catch (error) {
      await client.query("rollback").catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  },
};

/**
 * Who is asking, for row-level security (azure/migrations/010_row_level_security.sql).
 * A signed-in person, or "system" for code with no person (webhook, scheduled
 * jobs, login lookups, backups). The database role the app connects with
 * (crm_app) sees only the rows this person may see.
 */
export type Actor = { id: string; role: "super_admin" | "admin" | "user" } | "system";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ROLES = new Set(["super_admin", "admin", "user"]);

/** The statement that tells the database who is asking, for this transaction only. Values are checked, never free text. */
function actorStatement(actor: Actor): string {
  if (actor === "system") return "select set_config('app.role', 'system', true), set_config('app.user_id', '', true)";
  if (!UUID.test(actor.id) || !ROLES.has(actor.role)) throw new Error("Invalid database actor.");
  return `select set_config('app.role', '${actor.role}', true), set_config('app.user_id', '${actor.id}', true)`;
}

/**
 * The query helpers for one person (or "system"). Every statement runs in its
 * own short transaction that starts by saying who is asking, so row-level
 * security applies and a pooled connection never carries the previous person's
 * identity. Statements started together (Promise.all) use separate connections.
 * Use `.tx` to run several statements as one all-or-nothing unit.
 */
export function dbAs(actor: Actor): Queryable & { tx<T>(fn: (tx: Queryable) => Promise<T>): Promise<T> } {
  const statement = actorStatement(actor);
  async function inTransaction<T>(fn: (client: PoolClient) => Promise<T>): Promise<T> {
    const client = await getPool().connect();
    try {
      await client.query("begin");
      await client.query(statement);
      const result = await fn(client);
      await client.query("commit");
      return result;
    } catch (error) {
      await client.query("rollback").catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }
  return {
    ...queryable((text, params) => inTransaction((client) => client.query(text, params as unknown[]))),
    tx: <T>(fn: (tx: Queryable) => Promise<T>) =>
      inTransaction((client) => fn(queryable((text, params) => client.query(text, params as unknown[])))),
  };
}

/** For code with no signed-in person. */
export const dbSystem = dbAs("system");

/** True for a unique-constraint violation (for example a duplicate phone or wamid). */
export function isUniqueViolation(error: unknown): boolean {
  return (error as { code?: string } | null)?.code === "23505";
}
