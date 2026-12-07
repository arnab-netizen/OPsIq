import { withCanonicalEnforcement } from "@/lib/canonical-route-enforcement";
import { CAPABILITIES } from "@/domain/constants/capabilities";
import { verifyAuditChainIntegrity } from "@/infra/audit";

/**
 * Read-only hash-chain verification for the caller's own workspace. Owners hold audit:verify_integrity and get
 * counts, the head link and the anchor result only; the per-event deficiency list (ids, names, timestamps) stays
 * with audit:view holders. Never returns payloads or actors.
 */
export const GET = withCanonicalEnforcement(
  async (ctx) => {
    const r = await verifyAuditChainIntegrity(ctx.verifiedWorkspaceId, { anchor: ctx.request?.nextUrl.searchParams.get("anchor") ?? undefined });
    return {
      isValid: r.isValid,
      eventsChecked: r.eventsChecked,
      unlinked: r.unlinked,
      broken: r.broken,
      verifiedContinuousSince: r.verifiedContinuousSince ? r.verifiedContinuousSince.toISOString() : null,
      trailingEventUnverifiable: r.trailingEventUnverifiable,
      headLink: r.headLink,
      anchorStatus: r.anchorStatus ?? null,
      ...(ctx.verifiedCapabilities?.has(CAPABILITIES.AUDIT_VIEW)
        ? {
            deficiencies: r.deficiencies.slice(0, 50).map((d) => ({
              eventId: d.eventId,
              eventName: d.eventName,
              occurredAt: d.occurredAt.toISOString(),
              kind: d.kind,
            })),
          }
        : {}),
    };
  },
  { requireWorkspace: true, requireCapabilities: [CAPABILITIES.AUDIT_VERIFY_INTEGRITY] },
);
