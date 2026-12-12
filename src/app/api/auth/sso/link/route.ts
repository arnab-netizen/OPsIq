import { withCanonicalEnforcement, type CanonicalAuthContext } from "@/lib/canonical-route-enforcement";
import { db } from "@/lib/db";
import { NotFoundError } from "@/infra/errors";
import { beginSso, SSO_STATE_TTL_MS } from "@/services/auth/sso.service";
import { passkeyRp } from "@/services/auth/passkey.service";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** POST — a signed-in member starts linking their identity at their workspace's IdP. Returns the IdP URL; the browser-binding cookie is set on this response. */
export const POST = withCanonicalEnforcement(
  async (ctx: CanonicalAuthContext) => {
    const ws = await db.workspace.findUnique({ where: { id: ctx.verifiedWorkspaceId }, select: { slug: true } });
    if (!ws) throw new NotFoundError("Workspace", ctx.verifiedWorkspaceId);
    const { url, browserToken } = await beginSso(ws.slug, `${passkeyRp().origin}/api/auth/sso/callback`, { linkUserId: ctx.verifiedActorId });
    const headers = new Headers({ "content-type": "application/json", "cache-control": "no-store" });
    headers.append("set-cookie", `opsiq_sso_bind=${browserToken}; Path=/api/auth/sso; HttpOnly; SameSite=Lax; Max-Age=${SSO_STATE_TTL_MS / 1000}${process.env.NODE_ENV === "production" ? "; Secure" : ""}`);
    return new Response(JSON.stringify({ url }), { status: 200, headers });
  },
  { requireWorkspace: true }
);
