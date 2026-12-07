import { getToken } from "next-auth/jwt";
import { NextResponse, type NextRequest } from "next/server";
import { buildContentSecurityPolicy, createNonce, cspHeaderName, storageOrigin } from "@/lib/csp";
import { hasRole, type Role } from "@/lib/roles";
import { currentSession } from "@/lib/session";

const PROTECTED_ROUTE =
  /^(?:\/dashboard|\/contacts|\/groups|\/investors|\/follow-ups|\/my-profile|\/settings|\/security-log|\/broadcasts|\/templates|\/unread-messages|\/users|\/team|\/recent-chats)(?:\/|$)/;

/**
 * API routes anyone may call: they check their own credentials instead of a
 * session (NextAuth itself; the WhatsApp webhook signs each request with the
 * Meta app secret; the scheduled jobs send SCHEDULER_SECRET). Every other API
 * route needs a current session here, and checks it again itself.
 */
const PUBLIC_API = /^\/api\/(?:auth\/|whatsapp\/webhook$|(?:backup|broadcasts|follow-ups)\/trigger$)/;

/**
 * API routes that need more than a session (admin-hierarchy-plan.md §5). The
 * routes check again themselves; pages check with requireRole (404).
 */
const API_MIN_ROLE: Array<[RegExp, Role]> = [
  [/^\/api\/(?:export\/backup|backup\/upload)$/, "super_admin"],
  [/^\/api\/export\/(?:contacts|activity|broadcast\/[^/]+)$/, "admin"],
  [/^\/api\/contacts\/visible$/, "admin"],
];

const SESSION_COOKIES = ["next-auth.session-token", "__Secure-next-auth.session-token"];

/** Removes the session cookie (also NextAuth's split ".0", ".1" parts) from the browser. */
function clearSession(request: NextRequest, response: NextResponse): NextResponse {
  for (const { name } of request.cookies.getAll()) {
    if (SESSION_COOKIES.some((base) => name === base || name.startsWith(`${base}.`))) response.cookies.delete(name);
  }
  return response;
}

export async function proxy(request: NextRequest) {
  // getToken checks the signed session cookie locally; currentSessionRole then
  // makes sure the account still exists and its password hasn't changed since
  // (lib/session.ts, one cached database lookup).
  const token = await getToken({ req: request, secret: process.env.NEXTAUTH_SECRET });
  const session = token?.sub ? await currentSession(token.sub, token.pv, token.amr) : null;
  const role = session?.role ?? null;
  const signedIn = role !== null;
  // A valid cookie whose session has ended (password changed, account removed,
  // signed in without the emailed code, or from before these checks).
  const ended = Boolean(token?.sub) && !signedIn;
  const pathname = request.nextUrl.pathname;

  if (pathname.startsWith("/api/")) {
    if (!signedIn && !PUBLIC_API.test(pathname)) {
      const denied = NextResponse.json({ error: "Unauthorized" }, { status: 401 });
      return ended ? clearSession(request, denied) : denied;
    }
    // A temporary password (Users page) must be replaced first: no data until then.
    if (session?.mustChangePassword && !PUBLIC_API.test(pathname)) {
      return NextResponse.json({ error: "Choose your own password first (My Profile)." }, { status: 403 });
    }
    const needed = API_MIN_ROLE.find(([pattern]) => pattern.test(pathname))?.[1];
    if (needed && role && !hasRole(role, needed)) {
      return NextResponse.json({ error: "Not found" }, { status: 404 });
    }
    return NextResponse.next();
  }

  const isProtectedRoute = pathname === "/" || PROTECTED_ROUTE.test(pathname);
  if (!signedIn && isProtectedRoute) {
    const toLogin = NextResponse.redirect(new URL("/login", request.url));
    return ended ? clearSession(request, toLogin) : toLogin;
  }

  if (signedIn && pathname === "/login") {
    return NextResponse.redirect(new URL("/dashboard", request.url));
  }

  // Signed in with a temporary password (given on the Users page): every page
  // leads to My Profile until they choose their own (admin-hierarchy-plan.md §5.4).
  // Page loads are sent there; anything else (server actions posted to another
  // page) is refused. My Profile's own actions (POST to /my-profile) still work.
  if (session?.mustChangePassword && isProtectedRoute && pathname !== "/my-profile") {
    if (request.method === "GET" || request.method === "HEAD") {
      return NextResponse.redirect(new URL("/my-profile", request.url));
    }
    return NextResponse.json({ error: "Choose your own password first (My Profile)." }, { status: 403 });
  }

  // Content-Security-Policy with a fresh nonce (lib/csp.ts). Next.js reads the
  // nonce from the request's copy of the header and stamps it on its scripts;
  // app/layout.tsx reads x-nonce for the theme script.
  const nonce = createNonce();
  const policy = buildContentSecurityPolicy({
    nonce,
    isDev: process.env.NODE_ENV === "development",
    storageOrigin: storageOrigin(process.env.AZURE_STORAGE_CONNECTION_STRING),
  });
  const headerName = cspHeaderName();

  const requestHeaders = new Headers(request.headers);
  requestHeaders.set("x-nonce", nonce);
  requestHeaders.set(headerName, policy);
  const response = NextResponse.next({ request: { headers: requestHeaders } });
  response.headers.set(headerName, policy);
  return ended ? clearSession(request, response) : response;
}

export const config = {
  matcher: [
    // Every page and API route. Not Next.js build files or files from public/
    // (anything with a file extension).
    "/((?!_next/static|_next/image|favicon\\.ico|.*\\.[A-Za-z0-9]+$).*)",
  ],
};
