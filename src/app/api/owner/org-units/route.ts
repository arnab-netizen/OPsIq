import { withCanonicalEnforcement, type CanonicalAuthContext } from "@/lib/canonical-route-enforcement";
import { canonicalJson } from "@/lib/canonical-json-response";
import { CAPABILITIES } from "@/domain/constants/capabilities";
import { parseRequestBody } from "@/lib/validation";
import { z } from "zod";
import { createOrgUnit, listOrgStructure } from "@/services/workspace/org-structure.service";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** GET lists the optional org structure; POST creates a legal entity / department / team. Validation and authorisation live in the service. */
export const GET = withCanonicalEnforcement(
  async (ctx: CanonicalAuthContext) => canonicalJson({ units: await listOrgStructure(ctx.verifiedWorkspaceId, ctx.verifiedActorId) }, { status: 200, headers: { "cache-control": "no-store" } }),
  { requireWorkspace: true, requireCapabilities: [CAPABILITIES.OWNER_MANAGE] }
);
export const POST = withCanonicalEnforcement(
  async (ctx: CanonicalAuthContext) => {
    const body = await parseRequestBody(ctx.request!, z.record(z.string(), z.unknown()));
    return canonicalJson(await createOrgUnit(ctx.verifiedWorkspaceId, ctx.verifiedActorId, body), { status: 201, headers: { "cache-control": "no-store" } });
  },
  { requireWorkspace: true, requireCapabilities: [CAPABILITIES.OWNER_MANAGE] }
);
