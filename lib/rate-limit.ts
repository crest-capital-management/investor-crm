import { logActivitySafe } from "@/lib/activity";

/**
 * Per-person limits on the costly or sensitive actions (VAPT package 9): AI,
 * exports, uploads, WhatsApp sends, broadcasts and the message check. Like the
 * sign-in limit (lib/login-rate-limit.ts) the counts are kept in memory: the app
 * is one long-running Node process, and a restart only clears them.
 *
 * Each kind has one or more windows ("20 per 5 minutes and 200 per day"); a
 * call is refused while any window is full, and refused calls are not counted.
 */
type Window = { max: number; ms: number };

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;

const LIMITS = {
  /** Message drafts, prospect score, follow-up suggestion, chat summary, portfolio analysis, voice notes. */
  ai: { windows: [{ max: 20, ms: 5 * MINUTE }, { max: 200, ms: 24 * HOUR }], what: "AI requests" },
  /** Contacts, activity, broadcast recipients and backup downloads. */
  export: { windows: [{ max: 10, ms: HOUR }], what: "downloads" },
  /** Upload links handed out (each link takes one file) and pasted portfolio text. */
  upload: { windows: [{ max: 30, ms: 10 * MINUTE }], what: "uploads" },
  /** WhatsApp replies, templates, files and resends to one contact. */
  send: { windows: [{ max: 60, ms: MINUTE }], what: "messages sent" },
  /** Starting, scheduling or retrying a broadcast (not each batch of one being sent). */
  broadcast: { windows: [{ max: 10, ms: HOUR }], what: "broadcasts" },
  /** /api/messages/pulse: every 5 s per open tab, so this allows about five tabs. */
  pulse: { windows: [{ max: 60, ms: MINUTE }], what: "message checks" },
  /** Scheduled-job routes called with a wrong secret, counted per address. */
  scheduler: { windows: [{ max: 10, ms: 15 * MINUTE }], what: "failed attempts" },
} satisfies Record<string, { windows: Window[]; what: string }>;

export type LimitKind = keyof typeof LIMITS;

export type Refusal = { message: string; retryAfterSeconds: number };

const hits = new Map<string, number[]>();
/** When each person's refusal was last logged, so a refused burst is one Security log entry, not hundreds. */
const loggedUntil = new Map<string, number>();
let lastSweep = 0;

function longest(kind: LimitKind): number {
  return Math.max(...LIMITS[kind].windows.map((w) => w.ms));
}

/** Drops counts too old to matter, at most once a minute. */
function sweep(now: number) {
  if (now - lastSweep < MINUTE) return;
  lastSweep = now;
  for (const [key, times] of hits) {
    const kind = key.slice(0, key.indexOf(":")) as LimitKind;
    const keep = times.filter((t) => now - t < longest(kind));
    if (keep.length) hits.set(key, keep);
    else hits.delete(key);
  }
  for (const [key, until] of loggedUntil) if (until <= now) loggedUntil.delete(key);
}

function waitText(seconds: number): string {
  if (seconds < 60) return "a minute";
  const minutes = Math.ceil(seconds / 60);
  if (minutes < 60) return `${minutes} minutes`;
  const hours = Math.ceil(minutes / 60);
  return hours === 1 ? "an hour" : `${hours} hours`;
}

/** The refusal if a window is full right now, else null. Counts nothing. */
export function checkLimit(kind: LimitKind, who: string, now = Date.now()): Refusal | null {
  const times = hits.get(`${kind}:${who}`) ?? [];
  let waitMs = 0;
  for (const window of LIMITS[kind].windows) {
    const inWindow = times.filter((t) => now - t < window.ms);
    if (inWindow.length >= window.max) {
      // Free again once the oldest call that still fills this window has left it.
      waitMs = Math.max(waitMs, inWindow[inWindow.length - window.max] + window.ms - now);
    }
  }
  if (!waitMs) return null;
  const retryAfterSeconds = Math.max(1, Math.ceil(waitMs / 1000));
  return {
    message: `Too many ${LIMITS[kind].what}. Please try again in ${waitText(retryAfterSeconds)}.`,
    retryAfterSeconds,
  };
}

/** Counts one call. */
export function recordHit(kind: LimitKind, who: string, now = Date.now()): void {
  sweep(now);
  const key = `${kind}:${who}`;
  const times = (hits.get(key) ?? []).filter((t) => now - t < longest(kind));
  times.push(now);
  hits.set(key, times);
}

/** Writes the refusal to the Security log, once per person and kind until the wait is over. */
export async function logRefusal(kind: LimitKind, who: string, actorId: string | null, refusal: Refusal): Promise<void> {
  const key = `${kind}:${who}`;
  const now = Date.now();
  if ((loggedUntil.get(key) ?? 0) > now) return;
  loggedUntil.set(key, now + refusal.retryAfterSeconds * 1000);
  await logActivitySafe(actorId, {
    action: "security.rate_limited",
    outcome: "denied",
    entityType: "rate_limit",
    // Without a signed-in person (wrong scheduler secret) the address is who was refused: name it.
    entityId: actorId ? kind : `${kind}:${who}`,
    details: { limit: LIMITS[kind].what },
  });
}

/**
 * The usual check for a signed-in person: refuses (and logs it) when a window
 * is full, otherwise counts the call and returns null.
 */
export async function takeLimit(kind: LimitKind, personId: string): Promise<Refusal | null> {
  const refusal = checkLimit(kind, personId);
  if (refusal) {
    await logRefusal(kind, personId, personId, refusal);
    return refusal;
  }
  recordHit(kind, personId);
  return null;
}

/**
 * A 429 answer for an API route: JSON for the app's own fetch calls, plain text
 * for routes opened as a link (a download), so the browser shows a sentence.
 */
export function tooManyRequests(refusal: Refusal, as: "json" | "text" = "json"): Response {
  const headers = { "Retry-After": String(refusal.retryAfterSeconds), "Cache-Control": "no-store" };
  return as === "text"
    ? new Response(refusal.message, { status: 429, headers: { ...headers, "Content-Type": "text/plain; charset=utf-8" } })
    : Response.json({ error: refusal.message }, { status: 429, headers });
}

/** For tests: forgets every count. */
export function resetRateLimits(): void {
  hits.clear();
  loggedUntil.clear();
  lastSweep = 0;
}
