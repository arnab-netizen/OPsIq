import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { cookies } from "next/headers";
import { db } from "@/lib/db";
import { rateLimitClientKey, trustedClientAddress } from "@/lib/client-address";
import { requirePgRateLimit, RateLimitError, VERIFY_REDEEM_RATE_LIMIT } from "@/infra/rate-limit";
import { completeSso } from "@/services/auth/sso.service";
import { issueSession, writeSessionCookie } from "@/services/auth/session-lifecycle.service";
import { passkeyRp } from "@/services/auth/passkey.service";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** GET /api/auth/sso/callback — public; authorised by the single-use state issued at /start plus a verified ID token. Signs in an existing active member only. */
export const GET = async (request: NextRequest) => {
  const back = (e: string) => NextResponse.redirect(new URL(`/login?sso=${e}`, request.url));
  try {
    const ip = rateLimitClientKey(request.headers);
    await requirePgRateLimit(`sso-callback:${ip}`, VERIFY_REDEEM_RATE_LIMIT);
    const sp = request.nextUrl.searchParams;
    const { userId } = await completeSso(sp.get("state") ?? "", sp.get("code") ?? "", `${passkeyRp().origin}/api/auth/sso/callback`);
    const issued = await issueSession(db, { userId, ipAddress: trustedClientAddress(request.headers) ?? (ip !== "unknown" ? ip : null), userAgent: request.headers.get("user-agent") ?? null });
    writeSessionCookie(await cookies(), issued.token);
    return NextResponse.redirect(new URL("/dashboard", request.url), { headers: { "cache-control": "no-store" } });
  } catch (e) {
    return back(e instanceof RateLimitError ? "busy" : "failed");
  }
};
