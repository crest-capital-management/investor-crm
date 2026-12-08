import { NextResponse } from "next/server";
import { buildCrmBackup, encodeBackupFile } from "@/lib/backup";
import { logActivitySafe } from "@/lib/activity";
import { getPrincipalWithRole } from "@/lib/auth";
import { minRole } from "@/lib/permissions";
import { takeLimit, tooManyRequests } from "@/lib/rate-limit";

export const dynamic = "force-dynamic";

/**
 * Downloads a fresh full backup. Like the stored backups it is encrypted with
 * the backup key (lib/backup-encryption.ts), so it stays protected on the PC
 * it is saved to. It can be restored from Settings as it is; to read it
 * outside the CRM: node azure/decrypt-backup.mjs <file>.
 */
export async function GET() {
  const userId = (await getPrincipalWithRole(minRole("backup.manage")))?.id;
  if (!userId) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  const limited = await takeLimit("export", userId);
  if (limited) return tooManyRequests(limited, "text");

  let file: Buffer;
  try {
    file = encodeBackupFile(await buildCrmBackup());
  } catch (err) {
    const message = err instanceof Error ? err.message : "Unknown error";
    return NextResponse.json({ error: `Backup failed: ${message}` }, { status: 500 });
  }

  await logActivitySafe(userId, {
    action: "backup.download",
    entityType: "backup",
    details: { kind: "fresh full backup", bytes: file.length },
  });

  const today = new Date().toISOString().slice(0, 10);
  return new Response(new Uint8Array(file), {
    headers: {
      "Content-Type": "application/octet-stream",
      "Content-Disposition": `attachment; filename="crest-crm-backup-${today}.json.gz.enc"`,
      "Cache-Control": "no-store",
    },
  });
}
