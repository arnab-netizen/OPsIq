import { withCanonicalEnforcement } from "@/lib/canonical-route-enforcement";
import { CAPABILITIES } from "@/domain/constants/capabilities";
import { verifyAuditChainIntegrity } from "@/infra/audit";

/** Read-only hash-chain verification for the caller's own workspace. */
export const GET = withCanonicalEnforcement(
  async (ctx) => {
    const r = await verifyAuditChainIntegrity(ctx.verifiedWorkspaceId);
    return {
      isValid: r.isValid,
      eventsChecked: r.eventsChecked,
      unlinked: r.unlinked,
      broken: r.broken,
      verifiedContinuousSince: r.verifiedContinuousSince ? r.verifiedContinuousSince.toISOString() : null,
      trailingEventUnverifiable: r.trailingEventUnverifiable,
      deficiencies: r.deficiencies.slice(0, 50).map((d) => ({
        eventId: d.eventId,
        eventName: d.eventName,
        occurredAt: d.occurredAt.toISOString(),
        kind: d.kind,
      })),
    };
  },
  { requireWorkspace: true, requireCapabilities: [CAPABILITIES.AUDIT_VIEW] },
);
