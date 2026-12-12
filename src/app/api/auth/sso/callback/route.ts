import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { cookies } from "next/headers";
import { db } from "@/lib/db";
import { rateLimitClientKey, trustedClientAddress } from "@/lib/client-address";
import { requirePgRateLimit, RateLimitError, VERIFY_REDEEM_RATE_LIMIT } from "@/infra/rate-limit";
import { completeSso } from "@/services/auth/sso.service";
import { issueSession, writeSessionCookie } from "@/services/auth/session-lifecycle.service";
import { createLoginChallenge, mfaMethods } from "@/services/auth/mfa.service";
import { passkeyRp } from "@/services/auth/passkey.service";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
const SSO_BIND_COOKIE = "opsiq_sso_bind";

/**
 * GET /api/auth/sso/callback — public; authorised by the single-use, browser-bound state issued at /start plus a verified ID
 * token for an identity the member bound themselves. A member with an active second factor still completes it (SSO never
 * lowers their assurance); link mode issues no session.
 */
export const GET = async (request: NextRequest) => {
  const back = (e: string) => { const r = NextResponse.redirect(new URL(`/login?sso=${e}`, request.url)); r.cookies.delete({ name: SSO_BIND_COOKIE, path: "/api/auth/sso" }); return r; };
  try {
    const ip = rateLimitClientKey(request.headers);
    await requirePgRateLimit(`sso-callback:${ip}`, VERIFY_REDEEM_RATE_LIMIT);
    const sp = request.nextUrl.searchParams;
    const jar = await cookies();
    const out = await completeSso(sp.get("state") ?? "", sp.get("code") ?? "", `${passkeyRp().origin}/api/auth/sso/callback`, jar.get(SSO_BIND_COOKIE)?.value ?? "", sp.get("iss"));
    const done = (path: string) => { const r = NextResponse.redirect(new URL(path, request.url), { headers: { "cache-control": "no-store" } }); r.cookies.delete({ name: SSO_BIND_COOKIE, path: "/api/auth/sso" }); return r; };
    if (out.mode === "linked") return done("/settings/security?sso=linked");
    const ctx = { ipAddress: trustedClientAddress(request.headers) ?? (ip !== "unknown" ? ip : null), userAgent: request.headers.get("user-agent") ?? null };
    const methods = await mfaMethods(out.userId);
    if (methods.totp || methods.passkey) {
      const challenge = await createLoginChallenge(out.userId, ctx);
      return done(`/login#mfa=${encodeURIComponent(challenge)}&totp=${methods.totp ? 1 : 0}&passkey=${methods.passkey ? 1 : 0}`);
    }
    writeSessionCookie(jar, (await issueSession(db, { userId: out.userId, ...ctx })).token);
    return done("/dashboard");
  } catch (e) {
    return back(e instanceof RateLimitError ? "busy" : "failed");
  }
};
