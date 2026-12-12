import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { rateLimitClientKey } from "@/lib/client-address";
import { requirePgRateLimit, RateLimitError, VERIFY_REDEEM_RATE_LIMIT } from "@/infra/rate-limit";
import { beginSso } from "@/services/auth/sso.service";
import { passkeyRp } from "@/services/auth/passkey.service";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** GET /api/auth/sso/start?workspace=<slug> — public; redirects to the workspace's identity provider. Unknown workspace and disabled SSO look the same. */
export const GET = async (request: NextRequest) => {
  const back = (e: string) => NextResponse.redirect(new URL(`/login?sso=${e}`, request.url));
  try {
    await requirePgRateLimit(`sso-start:${rateLimitClientKey(request.headers)}`, VERIFY_REDEEM_RATE_LIMIT);
    const slug = request.nextUrl.searchParams.get("workspace") ?? "";
    if (!/^[a-z0-9-]{1,100}$/i.test(slug)) return back("unavailable");
    return NextResponse.redirect(await beginSso(slug, `${passkeyRp().origin}/api/auth/sso/callback`), { headers: { "cache-control": "no-store" } });
  } catch (e) {
    return back(e instanceof RateLimitError ? "busy" : "unavailable");
  }
};
