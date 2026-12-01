import type { Metadata } from "next";
import Link from "next/link";
import { ArrowLeft } from "lucide-react";
import { SettingsPanel } from "@/components/settings-panel";
import { requireRole } from "@/lib/auth";
import { minRole } from "@/lib/permissions";
import { getAppSettings } from "@/lib/settings";

export const metadata: Metadata = {
  title: "Settings",
};

/**
 * CRM settings: appearance, reminder email, notification bell, data & backup
 * and the security log. Kept apart from My Profile (the signed-in person's own
 * account), and reached from a button on My Profile. With roles (admin-hierarchy-plan.md, step 1) this page becomes
 * super admin only.
 */
export default async function SettingsPage() {
  await requireRole(minRole("settings.manage"));
  const settings = await getAppSettings();

  return (
    <div className="flex min-h-0 flex-col p-4 sm:p-6 lg:p-8">
      <Link
        href="/my-profile"
        className="inline-flex w-fit items-center gap-1 text-sm text-muted-foreground hover:text-foreground"
      >
        <ArrowLeft className="h-4 w-4" />
        My Profile
      </Link>
      <div className="mt-2">
        <h1 className="text-2xl font-semibold">Settings</h1>
        <p className="mt-1 text-sm text-muted-foreground">
          How the CRM looks, what it notifies you about, backups and the security log.
        </p>
      </div>

      <SettingsPanel
        initialSettings={settings}
        envReminderEmail={process.env.REMINDER_EMAIL_TO?.trim() || null}
      />
    </div>
  );
}
