import { NextResponse } from "next/server";
import { dbAs } from "@/lib/db";
import { isUuid } from "@/lib/sql";
import { contactScope } from "@/lib/access";
import { getPrincipal } from "@/lib/auth";
import { createSignedPortfolioUrl } from "@/lib/storage";

export const dynamic = "force-dynamic";

/** Downloads the original file of a portfolio update (signed-in owner only). */
export async function GET(
  _request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  const principal = await getPrincipal();
  if (!principal) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  // A malformed id, or an update of a contact this person can't see, finds nothing.
  let update: { file_path: string; file_name: string } | null = null;
  try {
    const params: unknown[] = [id];
    update = isUuid(id)
      ? await dbAs(principal).maybeOne<{ file_path: string; file_name: string }>(
          `select file_path, file_name from portfolio_updates
            where id = $1::uuid and deleted_at is null and ${contactScope(principal, params, "contact_id")}`,
          params,
        )
      : null;
  } catch {
    update = null;
  }
  if (!update) return new NextResponse("Update not found.", { status: 404 });

  const signed = await createSignedPortfolioUrl(update.file_path, update.file_name);
  if (!signed) return new NextResponse("The file could not be opened.", { status: 404 });
  return NextResponse.redirect(signed);
}
