"use server";

// scope: admin-only: every action here needs contacts.import or contacts.bulk_edit.
import { revalidatePath } from "next/cache";

import { logActivitySafe } from "@/lib/activity";
import { requireActionRole, type Principal } from "@/lib/auth";
import { minRole } from "@/lib/permissions";
import { dbAs } from "@/lib/db";
import { encryptField } from "@/lib/encryption";
import { emailHash, tagColumns } from "@/lib/pii";
import { PROTECTED_TAGS, TAG_OPTIONS } from "@/lib/tags";
import { parseTagCell } from "@/lib/tag-match";
import { normalizeToLocalPhone } from "@/lib/whatsapp";
import { isValidDate, isValidEmail, hasInvalidId, INVALID_ID_ERROR } from "@/lib/validate";

const CHUNK = 500;
const MAX_CONTACTS = 5000;
// ================= Bulk tag change =================

export type BulkTagMode = "add" | "remove" | "replace";

/**
 * Changes one tag on many contacts at once. "add" gives them the tag,
 * "remove" takes it off, "replace" makes it their only tag.
 */
export async function bulkChangeTags(
  ids: string[],
  mode: BulkTagMode,
  tag: string,
): Promise<{ success: true; updated: number } | { error: string }> {
  const { error: authError, userId, principal } = await requireActionRole(minRole("contacts.bulk_edit"));
  if (authError) return { error: "Unauthorized" };
  if (hasInvalidId(ids)) return { error: INVALID_ID_ERROR };

  const normalizedTag = TAG_OPTIONS.find((option) => option === tag.trim());
  if (!normalizedTag) return { error: "That tag is not available." };
  if (!["add", "remove", "replace"].includes(mode)) return { error: "Unknown action." };

  const contactIds = [...new Set(ids.map((id) => id.trim()).filter(Boolean))];
  if (contactIds.length === 0) return { error: "No contacts were selected." };
  if (contactIds.length > MAX_CONTACTS) return { error: `Please select at most ${MAX_CONTACTS} contacts at a time.` };

  let updated = 0;
  for (let i = 0; i < contactIds.length; i += CHUNK) {
    try {
      // Tags are encrypted, so the change is worked out here on the decrypted tags
      // (replaces public.bulk_change_contact_tags). The rows are locked while they
      // change, so a chunk is all or nothing.
      updated += await dbAs(principal).tx(async (tx) => {
        const rows = await tx.query<{ id: string; tags: string[] | null }>(
          "select id, tags from public.contacts where id = any($1::uuid[]) and deleted_at is null for update",
          [contactIds.slice(i, i + CHUNK)],
        );
        const changes = rows.flatMap((row) => {
          const current = row.tags ?? [];
          const has = current.includes(normalizedTag);
          let next: string[] | null = null;
          if (mode === "add" && !has) next = [...current, normalizedTag];
          else if (mode === "remove" && has) next = current.filter((value) => value !== normalizedTag);
          else if (mode === "replace" && !(current.length === 1 && has)) next = [normalizedTag];
          if (!next) return [];
          const { tags, tagHashes } = tagColumns(next);
          return [{ id: row.id, tags, tag_hashes: tagHashes }];
        });
        if (changes.length === 0) return 0;
        return tx.execute(
          `update public.contacts c set tags = r.tags, tag_hashes = r.tag_hashes
             from jsonb_to_recordset($1::jsonb) as r(id uuid, tags text[], tag_hashes text[])
            where c.id = r.id`,
          [JSON.stringify(changes)],
        );
      });
    } catch (error) {
      console.error("[bulkChangeTags] failed:", error instanceof Error ? error.message : error);
      await logActivitySafe(userId, {
        action: "contact.bulk_tags",
        outcome: "failed",
        entityType: "contact",
        details: { mode, tag: normalizedTag, selected: contactIds.length, updated },
      });
      return {
        error: updated > 0
          ? `Stopped part-way: ${updated} contacts were changed before an error. Please try again for the rest.`
          : "The tags could not be changed. Please try again.",
      };
    }
  }

  await logActivitySafe(userId, {
    action: "contact.bulk_tags",
    entityType: "contact",
    details: { mode, tag: normalizedTag, selected: contactIds.length, updated },
  });
  revalidatePath("/contacts");
  revalidatePath("/investors");
  return { success: true, updated };
}

// ================= Update from a file =================

/** One row of the uploaded file. Only phone is required; empty fields are ignored. */
export type ContactUpdateRow = {
  phone: string;
  name?: string;
  email?: string;
  company?: string;
  notes?: string;
  dateSaved?: string;
  tag?: string;
};

export type TagUpdateMode = "add" | "replace";

export interface ContactUpdatePreview {
  totalRows: number;
  /** Rows whose phone number matched a contact. */
  matched: number;
  /** Matched contacts where at least one value really changes. */
  willChange: number;
  /** Matched contacts whose values are already the same. */
  unchanged: number;
  notFound: number;
  invalid: number;
  duplicatesInFile: number;
  /** How many contacts change in each field. */
  fieldCounts: Record<string, number>;
  samples: Array<{ name: string; phone: string; changes: string[] }>;
  notFoundSamples: string[];
  invalidSamples: Array<{ row: number; reason: string }>;
  /** Every skipped row, so the whole list can be downloaded and fixed (capped at 5,000). */
  invalidRows: Array<{ row: number; phone: string; reason: string }>;
  notFoundRows: Array<{ row: number; phone: string }>;
}

type ExistingContact = {
  id: string;
  name: string;
  phone: string;
  email: string | null;
  company: string | null;
  notes: string | null;
  date_saved: string | null;
  tags: string[] | null;
};

type UpdateItem = {
  id: string;
  name?: string;
  email?: string;
  company?: string;
  notes?: string;
  date_saved?: string;
  tags?: string[];
};


async function planUpdate(
  principal: Principal,
  rows: ContactUpdateRow[],
  tagMode: TagUpdateMode,
): Promise<{ preview: ContactUpdatePreview; items: UpdateItem[] } | { error: string }> {
  let existing: ExistingContact[];
  try {
    existing = await dbAs(principal).query<ExistingContact>(
      `select id, name, phone, email, company, notes, date_saved, tags
         from public.contacts
        where deleted_at is null
        order by id asc`,
    );
  } catch {
    return { error: "The contacts could not be loaded." };
  }

  const byPhone = new Map<string, ExistingContact>();
  for (const contact of existing) {
    const key = normalizeToLocalPhone(String(contact.phone));
    if (key && !byPhone.has(key)) byPhone.set(key, contact);
  }

  const preview: ContactUpdatePreview = {
    totalRows: rows.length,
    matched: 0,
    willChange: 0,
    unchanged: 0,
    notFound: 0,
    invalid: 0,
    duplicatesInFile: 0,
    fieldCounts: {},
    samples: [],
    notFoundSamples: [],
    invalidSamples: [],
    invalidRows: [],
    notFoundRows: [],
  };
  // One entry per matched contact. A phone repeated in the file adds to the same entry:
  // its tags are merged, and for other fields a later row's value wins.
  const pending = new Map<string, { contact: ExistingContact; item: UpdateItem; fileTags: string[] }>();
  const countField = (field: string) => {
    preview.fieldCounts[field] = (preview.fieldCounts[field] ?? 0) + 1;
  };

  rows.forEach((row, index) => {
    const rowNumber = index + 2; // header is row 1
    const invalid = (reason: string) => {
      preview.invalid++;
      if (preview.invalidSamples.length < 10) preview.invalidSamples.push({ row: rowNumber, reason });
      if (preview.invalidRows.length < 5000) preview.invalidRows.push({ row: rowNumber, phone: String(row.phone ?? ""), reason });
    };

    const phoneKey = normalizeToLocalPhone(String(row.phone ?? ""));
    if (!phoneKey || !/^\d{7,15}$/.test(phoneKey)) return invalid("Phone number is missing or not valid.");

    const name = row.name?.trim() || undefined;
    const email = row.email?.trim().toLowerCase() || undefined;
    const company = row.company?.trim() || undefined;
    const notes = row.notes?.trim() || undefined;
    const dateSaved = row.dateSaved?.trim() || undefined;
    if (email && !isValidEmail(email)) return invalid(`Email "${row.email}" is not valid.`);
    if (dateSaved && !isValidDate(dateSaved)) return invalid(`Date "${row.dateSaved}" must be YYYY-MM-DD.`);
    const parsedTags = row.tag?.trim() ? parseTagCell(row.tag) : { tags: [] as string[] };
    if (parsedTags.unknown) return invalid(`Unknown tag "${parsedTags.unknown}".`);

    const contact = byPhone.get(phoneKey);
    if (!contact) {
      preview.notFound++;
      if (preview.notFoundSamples.length < 10) preview.notFoundSamples.push(String(row.phone));
      if (preview.notFoundRows.length < 5000) preview.notFoundRows.push({ row: rowNumber, phone: String(row.phone ?? "") });
      return;
    }
    let entry = pending.get(contact.id);
    if (entry) {
      preview.duplicatesInFile++;
    } else {
      entry = { contact, item: { id: contact.id }, fileTags: [] };
      pending.set(contact.id, entry);
    }

    // Only fields present in the file are considered, and only if they differ.
    const { item } = entry;
    if (name !== undefined && name !== contact.name) item.name = name;
    if (email !== undefined && email !== (contact.email ?? "").toLowerCase()) item.email = email;
    if (company !== undefined && company !== (contact.company ?? "")) item.company = company;
    if (notes !== undefined && notes !== (contact.notes ?? "")) item.notes = notes;
    if (dateSaved !== undefined && dateSaved !== (contact.date_saved ?? "").slice(0, 10)) item.date_saved = dateSaved;
    for (const tag of parsedTags.tags) {
      if (!entry.fileTags.includes(tag)) entry.fileTags.push(tag);
    }
  });

  const items: UpdateItem[] = [];
  for (const { contact, item, fileTags } of pending.values()) {
    const changes: string[] = [];
    if (item.name !== undefined) {
      changes.push(`Name: ${contact.name} → ${item.name}`);
      countField("Name");
    }
    if (item.email !== undefined) {
      changes.push(`Email: ${contact.email || "(empty)"} → ${item.email}`);
      countField("Email");
    }
    if (item.company !== undefined) {
      changes.push(`Company: ${contact.company || "(empty)"} → ${item.company}`);
      countField("Company");
    }
    if (item.notes !== undefined) {
      changes.push("Notes updated");
      countField("Notes");
    }
    if (item.date_saved !== undefined) {
      changes.push(`Date saved: ${contact.date_saved || "(empty)"} → ${item.date_saved}`);
      countField("Date saved");
    }
    if (fileTags.length > 0) {
      const current = contact.tags ?? [];
      // Replacing still keeps investor and shareholder tags, so nobody drops off the Investors page.
      const base = tagMode === "replace" ? current.filter((tag) => PROTECTED_TAGS.includes(tag)) : current;
      const next = [...base, ...fileTags.filter((tag) => !base.includes(tag))];
      const same = next.length === current.length && next.every((tag) => current.includes(tag));
      if (!same) {
        item.tags = next;
        changes.push(`Tags: ${current.length ? current.join(", ") : "(none)"} → ${next.join(", ")}`);
        countField("Tags");
      }
    }

    if (changes.length === 0) {
      preview.unchanged++;
      continue;
    }
    items.push(item);
    preview.willChange++;
    if (preview.samples.length < 8) preview.samples.push({ name: contact.name, phone: contact.phone, changes });
  }
  preview.matched = preview.willChange + preview.unchanged;

  return { preview, items };
}

/** Shows what an update from a file would change, without changing anything. */
export async function previewContactUpdate(
  rows: ContactUpdateRow[],
  tagMode: TagUpdateMode,
): Promise<{ preview: ContactUpdatePreview } | { error: string }> {
  const { error: authError, principal } = await requireActionRole(minRole("contacts.import"));
  if (authError) return { error: "Unauthorized" };
  if (!Array.isArray(rows) || rows.length === 0) return { error: "The file has no rows." };
  if (rows.length > 20000) return { error: "That file is too large. Please split it into smaller files." };

  const plan = await planUpdate(principal, rows, tagMode === "replace" ? "replace" : "add");
  if ("error" in plan) return plan;
  return { preview: plan.preview };
}

/** Applies an update from a file: only the columns in the file change, and empty cells never erase data. */
export async function applyContactUpdate(
  rows: ContactUpdateRow[],
  tagMode: TagUpdateMode,
): Promise<{ success: true; updated: number; preview: ContactUpdatePreview } | { error: string }> {
  const { error: authError, userId, principal } = await requireActionRole(minRole("contacts.import"));
  if (authError) return { error: "Unauthorized" };
  if (!Array.isArray(rows) || rows.length === 0) return { error: "The file has no rows." };
  if (rows.length > 20000) return { error: "That file is too large. Please split it into smaller files." };

  const plan = await planUpdate(principal, rows, tagMode === "replace" ? "replace" : "add");
  if ("error" in plan) return plan;

  let updated = 0;
  for (let i = 0; i < plan.items.length; i += CHUNK) {
    try {
      // Matching happened on the decrypted phones above; personal fields are written
      // encrypted, with the lookup hashes of the email and tags. (Replaces public.bulk_update_contacts,
      // which knows nothing about the hashes.) One statement, so a chunk is all or nothing.
      const chunk = plan.items.slice(i, i + CHUNK).map((item) => {
        const tags = item.tags === undefined ? null : tagColumns(item.tags);
        return {
          ...item,
          name: encryptField(item.name),
          email: encryptField(item.email),
          email_hash: item.email === undefined ? null : emailHash(item.email),
          company: encryptField(item.company),
          notes: encryptField(item.notes),
          tags: tags?.tags ?? null,
          tag_hashes: tags?.tagHashes ?? null,
        };
      });
      updated += await dbAs(principal).execute(
        `update public.contacts c
            set name = coalesce(r.name, c.name),
                email = coalesce(r.email, c.email),
                email_hash = case when r.email is null then c.email_hash else r.email_hash end,
                company = coalesce(r.company, c.company),
                notes = coalesce(r.notes, c.notes),
                date_saved = coalesce(r.date_saved, c.date_saved),
                tags = coalesce(r.tags, c.tags),
                tag_hashes = case when r.tags is null then c.tag_hashes else r.tag_hashes end
           from jsonb_to_recordset($1::jsonb) as r(
             id uuid, name text, email text, email_hash text, company text, notes text, date_saved date,
             tags text[], tag_hashes text[]
           )
          where c.id = r.id and c.deleted_at is null`,
        [JSON.stringify(chunk)],
      );
    } catch (error) {
      console.error("[applyContactUpdate] failed:", error instanceof Error ? error.message : error);
      await logActivitySafe(userId, {
        action: "contact.bulk_update",
        outcome: "failed",
        entityType: "contact",
        details: { rows: rows.length, planned: plan.items.length, updated, tagMode },
      });
      return {
        error: updated > 0
          ? `Stopped part-way: ${updated} contacts were updated before an error. Upload the file again; contacts already updated will show as unchanged.`
          : "The contacts could not be updated. Please try again.",
      };
    }
  }

  await logActivitySafe(userId, {
    action: "contact.bulk_update",
    entityType: "contact",
    details: { rows: rows.length, planned: plan.items.length, updated, tagMode },
  });
  revalidatePath("/contacts");
  revalidatePath("/investors");
  return { success: true, updated, preview: plan.preview };
}
