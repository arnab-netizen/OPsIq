/**
 * GET  /api/owner/finance/service-economics — list persisted per-service economics (OWNER_VIEW)
 * POST /api/owner/finance/service-economics — compute + persist a service line's contribution margin and
 *      profit-per-resource from the owner's own order figures (OWNER_MANAGE). Reuses the existing
 *      unit-economics domain and service-economics service unchanged.
 */
import { randomUUID } from "crypto";
import { z } from "zod/v4";
import type { Prisma } from "@/generated/prisma/client";
import { withCanonicalEnforcement, type CanonicalAuthContext } from "@/lib/canonical-route-enforcement";
import { canonicalJson } from "@/lib/canonical-json-response";
import { CAPABILITIES } from "@/domain/constants/capabilities";
import { AUDIT_EVENTS } from "@/domain/constants/audit-events";
import { parseRequestBody, uuidSchema } from "@/lib/validation";
import { db } from "@/lib/db";
import { emitAuditEvent } from "@/infra/audit";
import { NotFoundError } from "@/infra/errors";
import { listServiceEconomics, saveServiceEconomics, type SEDb } from "@/services/owner-finance/service-economics.service";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const money = z.number().finite().min(0).max(1e12);
const bodySchema = z.object({
  businessId: uuidSchema.optional(),
  serviceLine: z.string().trim().min(1).max(120),
  segment: z.string().trim().min(1).max(120).optional(),
  orders: z.array(z.object({
    revenue: money, labourCost: money.optional(), materialCost: money.optional(), deliveryCost: money.optional(),
    reworkCost: money.optional(), refundCost: money.optional(), otherDirectCost: money.optional(),
  }).strict()).min(1).max(5000),
  usage: z.object({ labourHours: money.optional(), machineHours: money.optional(), deliveryKm: money.optional() }).strict().optional(),
}).strict();

export const GET = withCanonicalEnforcement(
  async (ctx: CanonicalAuthContext) => listServiceEconomics(ctx.verifiedWorkspaceId),
  { requireCapabilities: [CAPABILITIES.OWNER_VIEW], requireWorkspace: true }
);

export const POST = withCanonicalEnforcement(
  async (ctx: CanonicalAuthContext) => {
    const input = await parseRequestBody(ctx.request!, bodySchema);
    if (input.businessId) {
      const business = await db.ownerBusiness.findFirst({ where: { id: input.businessId, workspaceId: ctx.verifiedWorkspaceId }, select: { id: true } });
      if (!business) throw new NotFoundError("OwnerBusiness", input.businessId);
    }
    // Record and audit commit together (existing tx-aware audit helper); an audit failure rolls the record back.
    const result = await db.$transaction(async (tx: Prisma.TransactionClient) => {
      const saved = await saveServiceEconomics(
        { ...input, workspaceId: ctx.verifiedWorkspaceId, createdByUserId: ctx.verifiedActorId },
        { db: tx as unknown as SEDb, uuid: () => randomUUID() },
      );
      await emitAuditEvent({
        eventName: AUDIT_EVENTS.OWNER_SERVICE_ECONOMICS_RECORDED, actorId: ctx.verifiedActorId, workspaceId: ctx.verifiedWorkspaceId,
        entityType: "OwnerServiceEconomics", entityId: input.businessId ?? ctx.verifiedWorkspaceId,
        payload: { serviceLine: saved.serviceLine, orders: input.orders.length, lossMaking: saved.lossMaking, contributionMarginPct: saved.contributionMarginPct },
        visibility: "internal",
      }, tx);
      return saved;
    });
    return canonicalJson(result, { status: 201 });
  },
  { requireCapabilities: [CAPABILITIES.OWNER_MANAGE], requireWorkspace: true }
);
