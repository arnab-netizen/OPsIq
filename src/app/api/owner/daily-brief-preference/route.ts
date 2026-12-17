/**
 * GET /api/owner/daily-brief-preference — whether the caller has opted in to the in-app daily briefing.
 * PUT /api/owner/daily-brief-preference — opt in/out ({ enabled: boolean }); idempotent, audited on change.
 * Workspace-scoped, per user. The briefing is in-app only; it is OFF until the owner opts in.
 */
import { withCanonicalEnforcement, type CanonicalAuthContext } from "@/lib/canonical-route-enforcement";
import { canonicalJson } from "@/lib/canonical-json-response";
import { CAPABILITIES } from "@/domain/constants/capabilities";
import { parseOrThrow } from "@/lib/validation";
import { DailyBriefPreferenceSchema, getDailyBriefPreference, setDailyBriefPreference } from "@/services/owner-mode/owner-daily-brief.service";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export const GET = withCanonicalEnforcement(
  async (ctx: CanonicalAuthContext) => {
    const pref = await getDailyBriefPreference(ctx.verifiedWorkspaceId, ctx.verifiedActorId);
    return canonicalJson(pref, { status: 200 });
  },
  { requireCapabilities: [CAPABILITIES.OWNER_VIEW], requireWorkspace: true },
);

export const PUT = withCanonicalEnforcement(
  async (ctx: CanonicalAuthContext) => {
    const body = await ctx.request!.json();
    const { enabled } = parseOrThrow(DailyBriefPreferenceSchema, body);
    const result = await setDailyBriefPreference({ workspaceId: ctx.verifiedWorkspaceId, userId: ctx.verifiedActorId, enabled });
    return canonicalJson(result, { status: 200 });
  },
  { requireCapabilities: [CAPABILITIES.OWNER_VIEW], requireWorkspace: true },
);
