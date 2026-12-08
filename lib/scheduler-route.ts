import { NextResponse } from "next/server";

import { safeEqual } from "@/lib/secure-compare";
import { clientIpFromForwardedFor } from "@/lib/login-rate-limit";
import { checkLimit, logRefusal, recordHit, tooManyRequests } from "@/lib/rate-limit";

/**
 * A POST handler for a scheduled job, called by the server's cron job with
 * `Authorization: Bearer <SCHEDULER_SECRET>`. A missing secret or a wrong
 * token gets the same generic 401. `run` returns the JSON body on success;
 * an error becomes a 500 with its message (or `failureMessage`).
 */
export function schedulerRoute(run: () => Promise<object>, failureMessage: string) {
  return async function POST(request: Request) {
    const authHeader = request.headers.get("authorization");
    const expectedSecret = process.env.SCHEDULER_SECRET;
    // Wrong secrets are counted per address; the right one is never limited.
    const address = clientIpFromForwardedFor(request.headers.get("x-forwarded-for")) ?? "unknown";
    const token = authHeader?.startsWith("Bearer ") ? authHeader.slice(7).trim() : "";

    if (!token || !expectedSecret || !safeEqual(token, expectedSecret)) {
      const refusal = checkLimit("scheduler", address);
      if (refusal) {
        await logRefusal("scheduler", address, null, refusal);
        return tooManyRequests(refusal);
      }
      recordHit("scheduler", address);
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    try {
      return NextResponse.json(await run());
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : failureMessage;
      return NextResponse.json({ error: message }, { status: 500 });
    }
  };
}
