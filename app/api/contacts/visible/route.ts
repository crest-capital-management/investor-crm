// scope: admin-only: the "Visible to" filter on the Contacts list (access.manage; proxy.ts also refuses users).
import { NextResponse } from "next/server";

import { getPrincipal } from "@/lib/auth";
import { can } from "@/lib/permissions";
import { contactIdsVisibleTo } from "@/lib/user-access";

export const dynamic = "force-dynamic";

/** The ids of the contacts one user can see ("?user=<id>") or that no user can see yet ("?user=none"). */
export async function GET(request: Request) {
  const principal = await getPrincipal();
  if (!principal) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (!can(principal.role, "access.manage")) return NextResponse.json({ error: "Not found" }, { status: 404 });

  const choice = new URL(request.url).searchParams.get("user") ?? "";
  try {
    const ids = await contactIdsVisibleTo(choice);
    if (!ids) return NextResponse.json({ error: "Unknown user" }, { status: 400 });
    return NextResponse.json({ ids }, { headers: { "Cache-Control": "private, no-store" } });
  } catch {
    return NextResponse.json({ error: "Could not load." }, { status: 500 });
  }
}
