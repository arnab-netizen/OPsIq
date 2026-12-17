import { db } from "@/lib/db";
import { withCanonicalEnforcement } from "@/lib/canonical-route-enforcement";
import type { CanonicalAuthContext } from "@/lib/canonical-route-enforcement";
import { CAPABILITIES } from "@/domain/constants/capabilities";
import { boundedIntParam } from "@/lib/bounded-int-param";

export const GET = withCanonicalEnforcement(
  async (ctx: CanonicalAuthContext) => {
    const workspaceId = ctx.verifiedWorkspaceId;

    // Get filter from query params
    const status = ctx.request?.nextUrl.searchParams.get("status");
    const limit = boundedIntParam(ctx.request?.nextUrl.searchParams.get("limit"), { fallback: 100, min: 1, max: 1000 });
    const offset = Math.max(parseInt(ctx.request?.nextUrl.searchParams.get("offset") || "0"), 0);

    // Build filter
    const where: Record<string, unknown> = {
      workspaceId,
    };

    if (status && ["pending", "blocked", "approved", "done", "failed"].includes(status)) {
      where.status = status;
    }

    // Fetch decisions
    const decisionsRaw = await db.operatorItem.findMany({
      where,
      select: {
        id: true,
        problem: true,
        action: true,
        impactExpected: true,
        confidence: true,
        status: true,
        blockStage: true,
        blockReason: true,
        createdAt: true,
        updatedAt: true,
      },
      orderBy: {
        createdAt: "desc",
      },
      take: limit,
      skip: offset,
    });

    const total = await db.operatorItem.count({ where });

    return {
      decisions: decisionsRaw.map((d: typeof decisionsRaw[0]) => ({
        id: d.id,
        title: d.problem,
        status: d.status,
        impact: d.impactExpected,
        confidence: d.confidence,
        blockStage: d.blockStage,
        blockReason: d.blockReason,
        createdAt: d.createdAt,
        updatedAt: d.updatedAt,
      })),
      total,
      limit,
      offset,
    };
  }, { requireWorkspace: true, requireCapabilities: [CAPABILITIES.ENGAGEMENT_VIEW] }
);
