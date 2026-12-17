import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { rateLimitClientKey } from "@/lib/client-address";
import { requirePgRateLimit, RateLimitError, VERIFY_REDEEM_RATE_LIMIT } from "@/infra/rate-limit";
import { beginSso, SSO_STATE_TTL_MS } from "@/services/auth/sso.service";
import { passkeyRp } from "@/services/auth/passkey.service";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const SSO_BIND_COOKIE = "opsiq_sso_bind";

/** GET /api/auth/sso/start?workspace=<slug> — public; redirects to the workspace's identity provider and binds the transaction to this browser. Unknown workspace and disabled SSO look the same. */
export const GET = async (request: NextRequest) => {
  const back = (e: string) => NextResponse.redirect(new URL(`/login?sso=${e}`, request.url));
  try {
    await requirePgRateLimit(`sso-start:${rateLimitClientKey(request.headers)}`, VERIFY_REDEEM_RATE_LIMIT);
    const slug = request.nextUrl.searchParams.get("workspace") ?? "";
    if (!/^[a-z0-9-]{1,100}$/i.test(slug)) return back("unavailable");
    const { url, browserToken } = await beginSso(slug, `${passkeyRp().origin}/api/auth/sso/callback`);
    const res = NextResponse.redirect(url, { headers: { "cache-control": "no-store" } });
    res.cookies.set(SSO_BIND_COOKIE, browserToken, { httpOnly: true, secure: process.env.NODE_ENV === "production", sameSite: "lax", path: "/api/auth/sso", maxAge: SSO_STATE_TTL_MS / 1000 });
    return res;
  } catch (e) {
    return back(e instanceof RateLimitError ? "busy" : "unavailable");
  }
};
