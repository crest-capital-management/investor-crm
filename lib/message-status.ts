// scope: checked-by-caller: messages are saved only by actions that checked canSeeContact, or by the system.
import { isUniqueViolation, dbSystem } from "@/lib/db";
import { attributionColumns } from "@/lib/attribution";
import { encryptField } from "@/lib/encryption";

/** Delivery states in order; a message never moves backwards. */
const STATUS_RANK: Record<string, number> = { sent: 1, delivered: 2, read: 3, failed: 4 };

export function isKnownStatus(status: string | undefined): boolean {
  return Boolean(status && status in STATUS_RANK);
}

/**
 * Plain-language reasons for WhatsApp's most common delivery error codes.
 * https://developers.facebook.com/docs/whatsapp/cloud-api/support/error-codes
 */
const ERROR_EXPLANATIONS: Record<number, string> = {
  130472: "Meta didn't deliver this message to this person (part of a Meta delivery experiment).",
  131021: "The recipient is the same as the sender number.",
  131026: "WhatsApp couldn't deliver it: the number isn't on WhatsApp, or the person can't receive this message.",
  131047: "The 24-hour reply window is closed; only approved templates can be sent.",
  131048: "Blocked as spam: too many messages to this number were reported or ignored.",
  131049:
    "WhatsApp held back this marketing message: this person has already received many marketing messages from businesses recently, or hasn't engaged with them, so Meta limits more. It isn't a CRM problem and you aren't charged. Ask them to message you first (then you can reply freely, even with files), or try again after a few days.",
  131050: "This person has opted out of marketing messages from businesses.",
  131051: "The message type isn't supported.",
  131052: "The media file couldn't be downloaded by WhatsApp.",
  131053: "The media file couldn't be uploaded to WhatsApp.",
  131056: "Too many messages sent to this person in a short time; try again later.",
  131042: "A payment problem with the WhatsApp Business account stopped the message. Check billing in WhatsApp Manager.",
  131031: "The WhatsApp Business account is restricted.",
  132000: "The template's variables don't match what Meta approved.",
  132001: "The template doesn't exist or isn't approved in that language.",
  132007: "The template text breaks WhatsApp's content policy.",
  132015: "The template is paused because of low quality.",
  132016: "The template is disabled because of low quality.",
};

export function describeDeliveryError(
  code: number | undefined,
  title?: string,
  detail?: string,
): string {
  const explained = code !== undefined ? ERROR_EXPLANATIONS[code] : undefined;
  const raw = [title, detail].filter(Boolean).join(" — ");
  const base = explained ?? (raw || "WhatsApp could not deliver this message.");
  return code !== undefined ? `${base} (code ${code})` : base;
}

/**
 * Who a message we sent came from (whatsapp_messages.origin): a person in the
 * CRM, a broadcast, the automatic reply, or the system.
 */
export type MessageOrigin = "user" | "broadcast" | "auto_reply" | "system";

/** SQL columns: who sent a message (sent_by, sent_by_name, sent_by_role) and how (origin). `table` = table name or alias. */
export function messageSenderColumns(table: string): string {
  return `${table}.origin, ${attributionColumns(`${table}.sent_by`, "sent_by")}`;
}

/** The columns the chat needs to show a message right after it is saved. */
const SAVED_COLUMNS = `id, direction, message_text, media_url, sent_at, created_at, status, status_error, ${messageSenderColumns("whatsapp_messages")}`;
export type SavedMessage = {
  id: string;
  direction: string;
  message_text: string | null;
  media_url: string | null;
  sent_at: string | null;
  created_at: string;
  status?: "sent" | "delivered" | "read" | "failed" | null;
  status_error?: string | null;
  origin?: MessageOrigin | null;
  sent_by?: string | null;
  sent_by_name?: string | null;
  sent_by_role?: string | null;
};

/**
 * Saves a message we sent, with WhatsApp's message ID (when there is one) so
 * its delivery status can be matched later.
 */
export async function insertOutboundMessage(
  row: {
    contact_id: string;
    message_text: string | null;
    media_url?: string | null;
    sent_at?: string;
    /** The person who sent it (null for broadcasts, auto-replies and the system). */
    sent_by: string | null;
    origin: MessageOrigin;
  },
  wamid: string | undefined,
): Promise<{ error: { message: string } | null; message?: SavedMessage }> {
  const base = {
    contact_id: row.contact_id,
    direction: "out",
    message_text: encryptField(row.message_text),
    media_url: encryptField(row.media_url ?? null),
    sent_at: row.sent_at ?? new Date().toISOString(),
  };

  if (wamid) {
    try {
      const message = await dbSystem.one<SavedMessage>(
        `insert into whatsapp_messages (contact_id, direction, message_text, media_url, sent_at, wamid, status, status_at, sent_by, origin)
         values ($1, $2, $3, $4, $5, $6, 'sent', $5, $7, $8)
         returning ${SAVED_COLUMNS}`,
        [base.contact_id, base.direction, base.message_text, base.media_url, base.sent_at, wamid, row.sent_by, row.origin],
      );
      return { error: null, message };
    } catch (err) {
      // The webhook already saved this message (an echo arrived first): only
      // record who sent it.
      if (isUniqueViolation(err)) {
        await dbSystem
          .execute("update whatsapp_messages set sent_by = $2, origin = $3 where wamid = $1 and origin is null", [
            wamid,
            row.sent_by,
            row.origin,
          ])
          .catch(() => undefined);
        return { error: null };
      }
      return { error: { message: errorMessage(err) } };
    }
  }

  try {
    const message = await dbSystem.one<SavedMessage>(
      `insert into whatsapp_messages (contact_id, direction, message_text, media_url, sent_at, sent_by, origin)
       values ($1, $2, $3, $4, $5, $6, $7)
       returning ${SAVED_COLUMNS}`,
      [base.contact_id, base.direction, base.message_text, base.media_url, base.sent_at, row.sent_by, row.origin],
    );
    return { error: null, message };
  } catch (err) {
    return { error: { message: errorMessage(err) } };
  }
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : "Database error.";
}

/**
 * Applies a delivery report from Meta to the message with that ID. Stale or
 * out-of-order reports are ignored (e.g. "sent" arriving after "delivered").
 * Returns false if no such message exists (yet).
 */
export async function applyDeliveryStatus(
  wamid: string,
  status: string,
  errorText: string | null,
  at: string,
): Promise<boolean> {
  if (!isKnownStatus(status)) return false;

  let message: { id: string; status: string | null } | null;
  try {
    message = await dbSystem.maybeOne<{ id: string; status: string | null }>(
      "select id, status from whatsapp_messages where wamid = $1 limit 1",
      [wamid],
    );
  } catch {
    return false;
  }
  if (!message) return false;

  const current = message.status as string | null;
  if (current && STATUS_RANK[current] >= STATUS_RANK[status] && current !== "failed") {
    return true;
  }
  // A failure is final: it can't be overwritten by a later "sent"/"delivered" echo.
  if (current === "failed") return true;

  try {
    await dbSystem.execute(
      "update whatsapp_messages set status = $1, status_error = $2, status_at = $3 where id = $4",
      [status, status === "failed" ? errorText : null, at, message.id],
    );
  } catch {
    // As before, a failed update doesn't change the result.
  }
  return true;
}
