// scope: system: attaches messages from a number to the contact just saved with that number.
import { dbSystem } from "@/lib/db";
import { phoneHash } from "@/lib/pii";
import { normalizeToLocalPhone } from "@/lib/whatsapp";

/**
 * Links WhatsApp messages that arrived from a number before it was saved as
 * a contact (contact_id = null) to the contact that now has that number.
 * Never throws: a failure here must not break adding or importing contacts.
 */
export async function linkUnmatchedMessages(
  contacts: Array<{ id: string; phone: string | null }>,
): Promise<void> {
  try {
    const idByPhone = new Map<string, string>();
    for (const contact of contacts) {
      const phone = normalizeToLocalPhone(contact.phone ?? "");
      if (phone) idByPhone.set(phone, contact.id);
    }
    const entries = [...idByPhone.entries()];

    // One statement per batch: each unmatched message gets the id of the contact with its phone
    // (by hash; messages saved before their hash was filled in, by the plain number).
    for (let i = 0; i < entries.length; i += 200) {
      const batch = entries.slice(i, i + 200);
      await dbSystem.execute(
        `update whatsapp_messages m
            set contact_id = x.id
           from unnest($1::text[], $2::text[], $3::uuid[]) as x(phone, phone_hash, id)
          where m.contact_id is null
            and (m.phone_hash = x.phone_hash or (m.phone_hash is null and m.phone = x.phone))`,
        [batch.map(([phone]) => phone), batch.map(([phone]) => phoneHash(phone)), batch.map(([, id]) => id)],
      );
    }
  } catch (err) {
    console.error("[link-messages] Could not link earlier WhatsApp messages:", err);
  }
}
