"use server";

import { revalidatePath } from "next/cache";
import { logActivitySafe } from "@/lib/activity";
import { requireActionRole } from "@/lib/auth";
import { minRole } from "@/lib/permissions";
import { db } from "@/lib/db";
import { encryptField } from "@/lib/encryption";
import type { AppSettings } from "@/lib/settings";

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export async function saveAppSettings(settings: AppSettings) {
  const { error: authError, userId } = await requireActionRole(minRole("settings.manage"));
  if (authError) return { error: "Unauthorized" };

  const reminderEmailTo = settings.reminderEmailTo?.trim() || null;
  if (reminderEmailTo && !EMAIL_PATTERN.test(reminderEmailTo)) {
    return { error: "Enter a valid email address for the reminder." };
  }

  try {
    await db.execute(
      `insert into app_settings (
         id, reminder_email_enabled, reminder_email_to, reminder_include_followups, reminder_include_unread,
         notify_messages, notify_followups, notify_broadcasts, updated_at
       ) values ('default', $1, $2, $3, $4, $5, $6, $7, $8)
       on conflict (id) do update set
         reminder_email_enabled = excluded.reminder_email_enabled,
         reminder_email_to = excluded.reminder_email_to,
         reminder_include_followups = excluded.reminder_include_followups,
         reminder_include_unread = excluded.reminder_include_unread,
         notify_messages = excluded.notify_messages,
         notify_followups = excluded.notify_followups,
         notify_broadcasts = excluded.notify_broadcasts,
         updated_at = excluded.updated_at`,
      [
        Boolean(settings.reminderEmailEnabled),
        encryptField(reminderEmailTo),
        Boolean(settings.reminderIncludeFollowUps),
        Boolean(settings.reminderIncludeUnread),
        Boolean(settings.notifyMessages),
        Boolean(settings.notifyFollowUps),
        Boolean(settings.notifyBroadcasts),
        new Date().toISOString(),
      ],
    );
  } catch {
    return {
      error:
        "Settings could not be saved. Please try again.",
    };
  }

  await logActivitySafe(userId, {
    action: "settings.update",
    entityType: "settings",
    details: {
      reminderEmailEnabled: Boolean(settings.reminderEmailEnabled),
      reminderEmailTo,
      reminderIncludeFollowUps: Boolean(settings.reminderIncludeFollowUps),
      reminderIncludeUnread: Boolean(settings.reminderIncludeUnread),
      notifyMessages: Boolean(settings.notifyMessages),
      notifyFollowUps: Boolean(settings.notifyFollowUps),
      notifyBroadcasts: Boolean(settings.notifyBroadcasts),
    },
  });
  revalidatePath("/settings");
  return { success: true as const };
}
