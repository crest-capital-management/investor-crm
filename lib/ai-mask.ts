import { db } from "@/lib/db";

/**
 * Hides personal details before text goes to the AI (VAPT package 10), and
 * puts them back in the AI's answer. lib/claude.ts runs every prompt through
 * this, so no feature can send them by accident.
 *
 * Known values (the contact's name and company, our own people's names) are
 * replaced wherever they appear; phone numbers, emails, PAN, Aadhaar, IFSC and
 * demat ids are found by their pattern; account and folio numbers by the label
 * in front of them (a long number alone could be an amount, e.g. ₹12.5 crore).
 * The same value always gets the same placeholder within one request.
 *
 * Not caught: names of other people (a spouse, a CA) and addresses, which have
 * no reliable pattern.
 */

/** What the caller knows about the person the request is about. */
export type KnownPeople = {
  contactName?: string | null;
  company?: string | null;
};

type Pattern = { kind: string; regex: RegExp; group?: number; keep?: (value: string) => boolean };

// Runs before the known names, so "rajesh@gmail.com" is hidden whole (not "[FIRST_NAME]@gmail.com").
// The look-behind starts a match only at the beginning of a run, which keeps a long run without "@" fast.
const EMAIL: Pattern = {
  kind: "EMAIL",
  regex: /(?<![A-Za-z0-9._%+-])[A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9-]{1,63}(?:\.[A-Za-z0-9-]{1,63})*\.[A-Za-z]{2,24}/g,
};

/** A labelled value that is really a year or period ("Account 2024-25", "Account FY2025"), or a plain number too short to be an id. */
function notAnId(value: string): boolean {
  return /^(?:FY)?\d{4}(?:[-/]\d{2,4})?$/i.test(value) || /^\d{1,4}$/.test(value);
}

// A digit run stops at a space or at a full stop / comma ending a sentence, but not inside a number (1,234 or 98.5).
// Order matters: the longer, more specific patterns run first.
const PATTERNS: Pattern[] = [
  // Account, folio, client / DP / BO ids and demat numbers, by their label. The label may be in the
  // cell before ("Client Code | ZX9911": spreadsheets are flattened with " | " between cells).
  {
    kind: "ACCOUNT",
    regex:
      /\b(?:(?:demat|bank|trading|savings)\s+(?:account|a\/c)|a\/c|acct|account|folio|client\s*id|client\s*code|dp\s*id|bo\s*id|demat|ucc)(?:\s*(?:no\.?|number|#|\(s\)))?\s*[:.\-|]?\s*([A-Z0-9][A-Z0-9/-]{3,})/gi,
    group: 1,
    keep: notAnId,
  },
  // Aadhaar by its label, also written without spaces.
  {
    kind: "AADHAAR",
    regex: /\b(?:aadhaar|aadhar|uid)(?:\s*(?:no\.?|number|#))?\s*[:.\-|]?\s*(\d{4}[ -]?\d{4}[ -]?\d{4})(?!\d)/gi,
    group: 1,
  },
  // NSDL demat ids (IN + 14 digits) and CDSL BO ids (16 digits).
  { kind: "ACCOUNT", regex: /\bIN\d{14}\b|(?<!\d|\d[.,])\d{16}(?!\d|[.,]\d)/g },
  { kind: "PAN", regex: /\b[A-Za-z]{5}\d{4}[A-Za-z]\b/g },
  { kind: "IFSC", regex: /\b[A-Z]{4}0[A-Z0-9]{6}\b/g },
  { kind: "AADHAAR", regex: /(?<!\d|\d[.,])\d{4}[ -]\d{4}[ -]\d{4}(?!\d|[.,]\d)/g },
  // Indian mobiles: +91 / 0 in front optional, spaces or dashes anywhere inside (98765 43210, 9876 543 210,
  // 98 7654 3210). Not right after ₹, Rs or INR: that is an amount. Landlines: STD code, then 6-8 digits.
  {
    kind: "PHONE",
    regex:
      /(?<!\w|\d[.,]|(?:₹|[Rr][Ss]\.?|INR)\s?)(?:(?:\+|00)?91[ -]?|0)?[6-9](?:[ -]?\d){9}(?!\w|[.,]\d)|(?<!\w|\d[.,])0\d{2,4}[ -]\d(?:[ -]?\d){5,7}(?!\w|[.,]\d)/g,
  },
];

const TEAM_CACHE_MS = 5 * 60 * 1000;
let teamCache: { at: number; names: string[] } | null = null;

/** The names of everyone with a CRM login, so the AI doesn't see who on our side said what. */
async function teamNames(): Promise<string[]> {
  if (teamCache && Date.now() - teamCache.at < TEAM_CACHE_MS) return teamCache.names;
  const rows = await db.query<{ name: string | null }>("select name from public.crm_users where name is not null");
  const names = rows.map((row) => row.name?.trim() ?? "").filter(Boolean);
  teamCache = { at: Date.now(), names };
  return names;
}

function escapeRegex(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** A whole-word, whitespace-tolerant pattern for a known value. */
function wordPattern(value: string, ignoreCase: boolean): RegExp {
  const body = value.trim().split(/\s+/).map(escapeRegex).join("\\s+");
  return new RegExp(`(?<![\\p{L}\\p{N}])${body}(?![\\p{L}\\p{N}])`, ignoreCase ? "giu" : "gu");
}

const TITLES = new Set(["mr", "mrs", "ms", "miss", "dr", "ca", "cs", "prof", "shri", "sri", "smt", "kumari"]);

/** The first name, skipping titles such as "CA" or "Dr." ("CA Rishu Goyal" -> "Rishu"). */
function firstName(name: string | null | undefined): string | null {
  const words = name?.trim().split(/\s+/).filter(Boolean) ?? [];
  const first = words.find((word) => !TITLES.has(word.replace(/\.$/, "").toLowerCase()));
  return first ?? null;
}

/** "RAJESH" or "rajesh" -> "Rajesh"; a name already in mixed case is left as written ("McDonald"). */
function titleCase(word: string): string {
  if (word !== word.toUpperCase() && word !== word.toLowerCase()) return word;
  return word.charAt(0).toUpperCase() + word.slice(1).toLowerCase();
}

/** Values shorter than this are left alone: "Al" or "Om" would hide ordinary words. */
const MIN_KNOWN_LENGTH = 3;

export class AiMasker {
  /** placeholder -> original text */
  private readonly originals = new Map<string, string>();
  /** original text (lower case) -> placeholder */
  private readonly placeholders = new Map<string, string>();
  private readonly counts = new Map<string, number>();
  private readonly known: Array<{ regex: RegExp; token: string; capitalOnly: boolean }> = [];

  constructor(people: KnownPeople, team: string[]) {
    // `capitalOnly`: matched in any case but only when it starts with a capital ("Will" or "WILL", not "will").
    const add = (value: string | null | undefined, token: string, capitalOnly: boolean, shown = value?.trim()) => {
      const clean = value?.trim();
      if (!clean || clean.length < MIN_KNOWN_LENGTH) return;
      this.known.push({ regex: wordPattern(clean, true), token, capitalOnly });
      this.originals.set(token, shown ?? clean);
    };
    // Full names and the company in any case; a first name alone only when capitalised.
    add(people.company, "[COMPANY]", false);
    add(people.contactName, "[CONTACT]", false);
    const first = firstName(people.contactName);
    // Put back as a name is written, even if it is stored as "RAJESH" or "rajesh".
    const shownFirst = first ? titleCase(first) : null;
    if (first && first !== people.contactName?.trim()) add(first, "[FIRST_NAME]", true, shownFirst ?? first);
    // Prompts may ask for [FIRST_NAME] even when the name is one word (or too short to hide): it must still be put back.
    if (shownFirst && !this.originals.has("[FIRST_NAME]")) this.originals.set("[FIRST_NAME]", shownFirst);
    team.forEach((name, index) => {
      const token = `[TEAM_${index + 1}]`;
      add(name, token, false);
      const teamFirst = firstName(name);
      if (teamFirst && teamFirst !== name) add(teamFirst, `[TEAM_${index + 1}_FIRST]`, true);
    });
    // Longest first, so "Kunal Shah" is hidden as one before "Kunal" alone.
    this.known.sort((a, b) => b.regex.source.length - a.regex.source.length);
  }

  private placeholderFor(kind: string, value: string): string {
    // One person, one placeholder: "+91 98765 43210" and "9876543210" are the same phone.
    const plain = value.replace(/[\s-]/g, "").toLowerCase();
    const key = `${kind}:${kind === "PHONE" ? plain.replace(/\D/g, "").slice(-10) : plain}`;
    const existing = this.placeholders.get(key);
    if (existing) return existing;
    const count = (this.counts.get(kind) ?? 0) + 1;
    this.counts.set(kind, count);
    const token = `[${kind}_${count}]`;
    this.placeholders.set(key, token);
    this.originals.set(token, value);
    return token;
  }

  /** The text with personal details replaced by placeholders. */
  mask(text: string): string {
    let out = text.replace(EMAIL.regex, (match) => this.placeholderFor(EMAIL.kind, match));
    for (const { regex, token, capitalOnly } of this.known) {
      out = out.replace(regex, (match) => (capitalOnly && match[0] === match[0].toLowerCase() ? match : token));
    }
    for (const { kind, regex, group, keep } of PATTERNS) {
      out = out.replace(regex, (match, ...groups) => {
        if (group === undefined) return this.placeholderFor(kind, match);
        const value = groups[group - 1] as string | undefined;
        if (!value || !/\d/.test(value) || keep?.(value)) return match; // a label followed by a word or a year, not an id
        return match.slice(0, match.length - value.length) + this.placeholderFor(kind, value);
      });
    }
    return out;
  }

  /** True once anything was hidden (the prompt then explains the placeholders). */
  get used(): boolean {
    return this.originals.size > 0;
  }

  /**
   * The AI's answer with the placeholders put back. With `json`, each value is
   * escaped so a name with a quote in it can't break the JSON.
   */
  unmask(text: string, json = false): string {
    if (!this.originals.size) return text;
    return text.replace(/\[[A-Z]+(?:_[A-Z0-9]+)*\]/gi, (token) => {
      const original = this.originals.get(token.toUpperCase());
      if (original === undefined) return token;
      return json ? JSON.stringify(original).slice(1, -1) : original;
    });
  }
}

/** A masker for one AI request about this contact (and our own team). */
export async function createAiMasker(people: KnownPeople): Promise<AiMasker> {
  let team: string[] = [];
  try {
    team = await teamNames();
  } catch {
    // Without the team list the contact's details and the patterns are still hidden.
  }
  return new AiMasker(people, team);
}

/** Told to the AI whenever a prompt contains placeholders. */
export const PLACEHOLDER_NOTE =
  "Some details are hidden behind placeholders in square brackets, such as [CONTACT], [FIRST_NAME], [COMPANY], [TEAM_1] or [PHONE_1]. " +
  "Use them exactly as written wherever you need that detail (for example, address the contact as [FIRST_NAME]); never guess what they stand for, and never make up new placeholders.";
