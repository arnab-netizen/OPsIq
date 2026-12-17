/**
 * POST /api/owner/standing-instructions/[id]/revoke — withdraw a standing instruction (OWNER_MANAGE, owner-only, audited).
 * The row is kept (status "revoked"); queued work it authorised is revalidated and refused/returned to the owner.
 */
import { isActiveWorkspaceOwner } from "@/policies/workspace-owner";
import { z } from "zod";
import { withCanonicalEnforcement, type CanonicalAuthContext } from "@/lib/canonical-route-enforcement";
import { canonicalJson } from "@/lib/canonical-json-response";
import { CAPABILITIES } from "@/domain/constants/capabilities";
import { parseOrThrow, parseRequestBody, uuidSchema } from "@/lib/validation";
import { revokeStandingInstruction } from "@/services/owner-mode/owner-load.service";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const schema = z.object({ reason: z.string().trim().max(500).optional() }).strict();

export const POST = withCanonicalEnforcement(
  async (ctx: CanonicalAuthContext, params: Record<string, string>) => {
    const instructionId = parseOrThrow(uuidSchema, params.id);
    const { reason } = await parseRequestBody(ctx.request!, schema);
    const r = await revokeStandingInstruction({ workspaceId: ctx.verifiedWorkspaceId, instructionId, actorId: ctx.verifiedActorId, actorIsOwner: await isActiveWorkspaceOwner(ctx.verifiedWorkspaceId, ctx.verifiedActorId), reason });
    return canonicalJson({ ok: true, revoked: r.revoked }, { status: 200 });
  },
  { requireCapabilities: [CAPABILITIES.OWNER_MANAGE], requireWorkspace: true }
);
