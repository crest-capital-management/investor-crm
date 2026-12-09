import type { QueryResultRow } from "pg";

import { canSeeContact } from "@/lib/access";
import { withCanModify } from "@/lib/attribution";
import type { Principal } from "@/lib/auth";
import { dbAs, dbSystem } from "@/lib/db";
import { decryptJson } from "@/lib/encryption";
import { can } from "@/lib/permissions";
import { hasRole } from "@/lib/roles";
import { FOLLOW_UP_COLUMNS, MEETING_NOTE_COLUMNS } from "@/lib/detail-columns";
import { messageSenderColumns } from "@/lib/message-status";
import { withDecryptedAnalysis } from "@/lib/pii";
import { PORTFOLIO_UPDATE_COLUMNS, type PortfolioUpdate } from "@/lib/portfolio-types";
import { PROSPECT_SCORE_COLUMNS, type ProspectScore } from "@/lib/prospect-score-types";
import { loadContactSection, type ContactSectionInfo } from "@/lib/sections";
import { getUnreadCountsByContact } from "@/lib/unread";
import type { ContactRow } from "@/components/contact-details-dialog";
import type { WhatsAppMessage } from "@/components/whatsapp-history";
import type { MeetingNote } from "@/app/contacts/actions";
import type { FollowUp } from "@/app/investors/actions";

/**
 * A contact's groups as a JSON column named contact_groups, in the shape the
 * app has always used: [{ groups: { id, name } }]. Needs the contact aliased `c`.
 * (contact_groups.group_id cascades on delete, so every row has its group.)
 */
export const CONTACT_GROUPS_COLUMN = `coalesce(
  (select json_agg(json_build_object('groups', json_build_object('id', g.id, 'name', g.name)))
     from public.contact_groups cg
     join public.groups g on g.id = cg.group_id
    where cg.contact_id = c.id),
  '[]'::json
) as contact_groups`;

/** One line of a contact's History card (admins and super admins). */
export type ContactHistoryEntry = {
  id: number;
  occurred_at: string;
  action: string;
  outcome: string;
  actor_name: string | null;
  actor_role: string | null;
  /** A short summary, e.g. "changed: phone, email" (no personal values). */
  summary: string | null;
};

const HISTORY_LIMIT = 30;

/** A short, value-free summary of an entry's details for the History card. */
function historySummary(action: string, details: unknown): string | null {
  let parsed: Record<string, unknown> | null;
  try {
    parsed = decryptJson<Record<string, unknown>>(details);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object") return null;
  if (action === "contact.update" && parsed.changes && typeof parsed.changes === "object") {
    return `changed: ${Object.keys(parsed.changes).join(", ").replace(/_/g, " ")}`;
  }
  if (action === "contact.tags_change") {
    return parsed.added ? `added tag ${String(parsed.added)}` : parsed.removed ? `removed tag ${String(parsed.removed)}` : null;
  }
  if (action === "contact.score_set") return parsed.score == null ? "manual score removed" : `score ${String(parsed.score)}`;
  if (action.startsWith("follow_up.") && parsed.dueDate) return `due ${String(parsed.dueDate)}`;
  return null;
}

/** The latest activity on one contact, newest first. */
async function loadContactHistory(contactId: string): Promise<ContactHistoryEntry[]> {
  const rows = await dbSystem.query<Omit<ContactHistoryEntry, "summary"> & { details: string | null }>(
    `select l.id, l.occurred_at, l.action, l.outcome, l.actor_role, l.details,
            (select coalesce(nullif(u.name, ''), u.email) from public.crm_users u where u.id = l.actor_id) as actor_name
       from public.activity_log l
      where l.contact_id = $1
      order by l.occurred_at desc, l.id desc
      limit ${HISTORY_LIMIT}`,
    [contactId],
  );
  return rows.map(({ details, ...row }) => ({ ...row, summary: historySummary(row.action, details) }));
}

export type DetailContact = ContactRow & {
  whatsapp_summary: string | null;
  whatsapp_summary_generated_at: string | null;
};

/** Everything the contact / investor detail screen needs, as its props. */
export type ContactDetailData = {
  contact: DetailContact;
  section: ContactSectionInfo | null;
  initialNotes: MeetingNote[];
  notesError: string | null;
  initialFollowUps: FollowUp[];
  followUpsError: string | null;
  initialWhatsAppMessages: WhatsAppMessage[];
  whatsAppMessagesError: string | null;
  initialWhatsAppSummary: string | null;
  initialWhatsAppSummaryGeneratedAt: string | null;
  initialPortfolioUpdates: PortfolioUpdate[];
  portfolioUpdatesError: string | null;
  initialProspectScore: ProspectScore | undefined;
  prospectScoreError: string | null;
  initialUnreadCount: number;
  /** The contact's activity (admins and super admins only; null for users or when it could not load). */
  history: ContactHistoryEntry[] | null;
  /** Shows the Access card (which users can see the contact): admins and super admins. */
  canManageAccess: boolean;
  /** Shows "Erase permanently": super admins. */
  canErase: boolean;
};

/**
 * Loads a contact and every section of its detail screen. Returns null when the
 * contact doesn't exist, is deleted, or the id is malformed. Each section loads
 * on its own (in parallel), so one failing query only hides that section.
 * `principal` decides which notes, follow-ups and portfolio updates the person
 * may edit or delete (users: only their own).
 */
export async function loadContactDetail(id: string, principal: Principal): Promise<ContactDetailData | null> {
  let contact: DetailContact | null;
  try {
    contact = await dbAs(principal).maybeOne<DetailContact>(
      `select c.id, c.name, c.phone, c.email, c.company, c.tags, c.date_saved, c.notes,
              c.whatsapp_summary, c.whatsapp_summary_generated_at,
              ${CONTACT_GROUPS_COLUMN}
         from public.contacts c
        where c.id = $1 and c.deleted_at is null`,
      [id],
    );
  } catch {
    contact = null;
  }
  if (!contact) return null;
  // A contact the person may not see is "not found", like a missing one.
  if (!(await canSeeContact(principal, id).catch(() => false))) return null;

  async function load<T extends QueryResultRow>(sql: string): Promise<{ data: T[]; error: unknown }> {
    try {
      return { data: await dbAs(principal).query<T>(sql, [id]), error: null };
    } catch (error) {
      return { data: [], error };
    }
  }

  const [notes, followUps, messages, portfolioUpdates, prospectScore, unreadCounts, section] = await Promise.all([
    load<MeetingNote>(
      `select ${MEETING_NOTE_COLUMNS} from public.interactions i
        where i.contact_id = $1 and i.type = 'meeting' and i.deleted_at is null
        order by i.created_at desc`,
    ),
    load<FollowUp>(
      `select ${FOLLOW_UP_COLUMNS} from public.follow_ups f
        where f.contact_id = $1 and f.deleted_at is null
        order by f.is_done asc, f.due_date asc, f.created_at asc`,
    ),
    load<WhatsAppMessage>(
      `select m.*, ${messageSenderColumns("m")} from public.whatsapp_messages m
        where m.contact_id = $1 and m.deleted_at is null
        order by m.sent_at asc`,
    ),
    load<PortfolioUpdate>(
      `select ${PORTFOLIO_UPDATE_COLUMNS} from public.portfolio_updates
        where contact_id = $1 and deleted_at is null
        order by created_at desc`,
    ),
    load<ProspectScore>(`select ${PROSPECT_SCORE_COLUMNS} from public.contacts where id = $1`),
    getUnreadCountsByContact(principal),
    loadContactSection(id),
  ]);
  const isAdmin = hasRole(principal.role, "admin");
  const history = isAdmin ? await loadContactHistory(id).catch(() => null) : null;

  const score = prospectScore.data[0];

  return {
    contact,
    // Users can't move contacts between sections (sections.manage / bulk edit), so no section field.
    section: isAdmin ? section : null,
    initialNotes: notes.error ? [] : withCanModify(notes.data, principal),
    notesError: notes.error ? "Meeting notes could not be loaded." : null,
    initialFollowUps: followUps.error ? [] : withCanModify(followUps.data, principal),
    followUpsError: followUps.error ? "Follow-ups could not be loaded." : null,
    initialWhatsAppMessages: messages.error ? [] : messages.data,
    whatsAppMessagesError: messages.error ? "WhatsApp messages could not be loaded." : null,
    initialWhatsAppSummary: contact.whatsapp_summary ?? null,
    initialWhatsAppSummaryGeneratedAt: contact.whatsapp_summary_generated_at ?? null,
    initialPortfolioUpdates: portfolioUpdates.error
      ? []
      : withCanModify(
          portfolioUpdates.data.map(withDecryptedAnalysis).map((u) => ({ ...u, created_by: u.created_by ?? null })),
          principal,
        ),
    portfolioUpdatesError: portfolioUpdates.error ? "Portfolio updates could not be loaded." : null,
    initialProspectScore: prospectScore.error || !score ? undefined : score,
    prospectScoreError: prospectScore.error ? "The prospect score could not be loaded." : null,
    initialUnreadCount: unreadCounts[contact.id] ?? 0,
    history,
    canManageAccess: can(principal.role, "access.manage"),
    canErase: can(principal.role, "contacts.erase"),
  };
}
