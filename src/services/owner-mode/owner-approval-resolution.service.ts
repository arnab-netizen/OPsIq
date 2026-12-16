/**
 * Jarvis 360 gap-closure (G07,G08,G10) — live owner approval resolution (DI).
 *
 * Strict re-audit finding: approval memory + standing instructions were persisted but
 * never consulted by any live approval flow, so the owner's workload was never reduced.
 *
 * This composes the existing Slice-4 pieces into ONE live decision used before asking
 * the owner to approve:
 *   1. standing instruction for the scope (auto_allow / forbidden / needs_approval)
 *   2. recorded approval memory (content-hash + risk-class reuse)
 * When OpsIQ can auto-handle (standing auto-allow or remembered approval), it records an
 * attention event flagged handledByOpsIQ so "approvals avoided" is observable in the
 * control center, and audits the auto-handle. Otherwise the owner must decide.
 *
 * Reuses owner-load.service + approval-memory.service (no duplicate approval engine).
 */

import { emitAuditEvent } from "@/infra/audit";
import { AUDIT_EVENTS } from "@/domain/constants/audit-events";
import { db } from "@/lib/db";
import { ValidationError } from "@/infra/errors";
import type { Prisma } from "@/generated/prisma/client";
import type { ApprovalRiskClass } from "@/domain/owner-mode/approval-memory";
import {
  isApprovalRemembered,
  type ApprovalMemoryDeps,
} from "@/services/owner-mode/approval-memory.service";
import {
  evaluateStandingAuthority,
  recordAttentionEvent,
  type OwnerLoadDeps,
} from "@/services/owner-mode/owner-load.service";

export interface ResolveOwnerApprovalInput {
  workspaceId: string;
  /** Approval-memory + standing-instruction scope, e.g. "pricing.discount". */
  scope: string;
  /** Stable content hash of the decision being approved (see hashApprovalContent). */
  contentHash: string;
  riskClass: ApprovalRiskClass;
  actionType: string;
  amount?: number | null;
  /** Narrows standing-instruction lookup to this business (never another business's instruction). */
  businessId?: string | null;
  /**
   * The governed record this decision is for (an owner action id). It keys the authority record that execution
   * later revalidates (revalidateStandingAuthority) and correlates decision → execution → proof → outcome.
   */
  subjectRef?: string;
}

/** A governed action carries no monetary amount, so a request bound to one is evaluated as "amount unknown": it can
 *  never pass an instruction's maximum (unknown is not zero). */
const UNKNOWN_AMOUNT = Number.MAX_VALUE;

/**
 * Standing authority for a subject is bound to the governed action itself, never to the caller's description: the
 * action must exist in THIS workspace, its business and action type come from its own record (a caller's differing
 * claim is refused), and the policy scope must belong to the action's domain. Finance is the domain with delegated
 * execution; any other subject is refused rather than trusted.
 */
async function bindToGovernedAction(input: ResolveOwnerApprovalInput): Promise<ResolveOwnerApprovalInput> {
  const action = await db.ownerFinanceAction.findFirst({
    where: { id: input.subjectRef, workspaceId: input.workspaceId },
    select: { businessId: true, recommendationCode: true },
  });
  if (!action) throw new ValidationError("The subject is not a governed action in this workspace.");
  if (input.businessId && input.businessId !== action.businessId) throw new ValidationError("The subject belongs to a different business.");
  if (input.actionType !== action.recommendationCode) throw new ValidationError("The action type does not match the governed action.");
  if (!input.scope.startsWith("finance.")) throw new ValidationError("The standing-policy scope does not cover this action's domain.");
  return { ...input, businessId: action.businessId, actionType: action.recommendationCode, amount: UNKNOWN_AMOUNT };
}

export type OwnerApprovalOutcome = "auto_handled" | "forbidden" | "needs_owner_approval";

export interface OwnerApprovalResolution {
  outcome: OwnerApprovalOutcome;
  reason: "standing_instruction_allow" | "standing_instruction_forbidden" | "approval_memory" | "owner_decision_required";
  /** True only when the owner must personally act. */
  ownerActionRequired: boolean;
  /** True when OpsIQ removed this from the owner's plate (workload reduction). */
  handledByOpsIQ: boolean;
}

export interface OwnerApprovalResolutionDeps {
  memory?: ApprovalMemoryDeps;
  load?: OwnerLoadDeps;
}

function resolveTransactionDb(deps: OwnerApprovalResolutionDeps): typeof db {
  const injected = deps.load?.db as unknown as { $transaction?: unknown } | undefined;
  return injected?.$transaction != null ? (injected as unknown as typeof db) : db;
}

async function autoHandled(
  input: ResolveOwnerApprovalInput,
  reason: OwnerApprovalResolution["reason"],
  forbidden: boolean,
  deps: OwnerApprovalResolutionDeps,
  instructionId: string | null = null
): Promise<OwnerApprovalResolution> {
  const txDb = resolveTransactionDb(deps);
  await txDb.$transaction(async (tx: Prisma.TransactionClient) => {
    await recordAttentionEvent(
      {
        workspaceId: input.workspaceId,
        eventType: forbidden ? "approval.auto_blocked" : "approval.auto_approved",
        severity: forbidden ? "high" : "low",
        disposition: "auto_handle",
        ownerDecisionRequired: false,
        handledByOpsIQ: true,
        sourceRef: input.subjectRef ?? `${input.scope}:${input.contentHash.slice(0, 12)}`,
      },
      { ...(deps.load ?? {}), db: tx as unknown as OwnerLoadDeps["db"], auditClient: tx },
    );
    await emitAuditEvent(
      {
        workspaceId: input.workspaceId,
        eventName: AUDIT_EVENTS.OWNER_APPROVAL_AUTO_HANDLED,
        actorType: "system",
        entityType: "owner_approval",
        entityId: input.subjectRef ?? `${input.scope}:${input.contentHash.slice(0, 12)}`,
        payload: {
          scope: input.scope, reason, forbidden,
          ...(input.subjectRef ? { subjectRef: input.subjectRef, instructionId, businessId: input.businessId ?? null, actionType: input.actionType, riskClass: input.riskClass, bound: true } : {}),
        },
      },
      tx,
    );
  });
  return {
    outcome: forbidden ? "forbidden" : "auto_handled",
    reason,
    ownerActionRequired: false,
    handledByOpsIQ: true,
  };
}

/**
 * Decide whether OpsIQ can handle an approval on the owner's behalf (standing
 * instruction or remembered approval) or the owner must decide. Workspace-scoped.
 */
export async function resolveOwnerApproval(
  rawInput: ResolveOwnerApprovalInput,
  injected?: OwnerApprovalResolutionDeps
): Promise<OwnerApprovalResolution> {
  const deps = injected ?? {};
  const input = rawInput.subjectRef ? await bindToGovernedAction(rawInput) : rawInput;

  // 1. Standing instruction for this scope.
  const { outcome: standing, instructionId } = await evaluateStandingAuthority(
    { workspaceId: input.workspaceId, businessId: input.businessId ?? null, scope: input.scope, actionType: input.actionType, amount: input.amount ?? null, riskClass: input.riskClass },
    deps.load
  );
  if (standing === "forbidden") {
    return autoHandled(input, "standing_instruction_forbidden", true, deps, instructionId);
  }
  if (standing === "auto_allow") {
    return autoHandled(input, "standing_instruction_allow", false, deps, instructionId);
  }

  // 2. Recorded approval memory (content-hash + risk reuse).
  const remembered = await isApprovalRemembered(
    { workspaceId: input.workspaceId, scope: input.scope, contentHash: input.contentHash, riskClass: input.riskClass },
    deps.memory
  );
  if (remembered) {
    return autoHandled(input, "approval_memory", false, deps);
  }

  // 3. Genuine owner decision required.
  const txDb = resolveTransactionDb(deps);
  await txDb.$transaction(async (tx: Prisma.TransactionClient) => {
    await recordAttentionEvent(
      {
        workspaceId: input.workspaceId,
        eventType: "approval.owner_decision_required",
        severity: input.riskClass === "critical" || input.riskClass === "high" ? "high" : "medium",
        disposition: "owner_decision",
        ownerDecisionRequired: true,
        handledByOpsIQ: false,
        sourceRef: input.subjectRef ?? `${input.scope}:${input.contentHash.slice(0, 12)}`,
      },
      { ...(deps.load ?? {}), db: tx as unknown as OwnerLoadDeps["db"], auditClient: tx },
    );
  });
  return {
    outcome: "needs_owner_approval",
    reason: "owner_decision_required",
    ownerActionRequired: true,
    handledByOpsIQ: false,
  };
}

export type StandingAuthorityRevalidation =
  | { status: "not_applicable" }
  | { status: "valid"; instructionId: string | null }
  | { status: "lapsed"; reason: "forbidden" | "needs_owner_approval"; instructionId: string | null };

/**
 * Queued-work authority revalidation: work whose authority was a standing instruction (recorded by
 * resolveOwnerApproval for this subject) is re-evaluated against the CURRENT instruction when it executes. A revoked,
 * expired, superseded or narrowed instruction no longer authorises it: a now-forbidden action is refused outright,
 * one that merely needs approval returns to the owner. Work with no standing-policy authority record is not governed
 * here (its authority is the owner's own assignment or approval).
 */
export async function revalidateStandingAuthority(
  input: { workspaceId: string; subjectRef: string },
  injected?: OwnerLoadDeps,
  /** Inside the executing transaction: the deciding instruction is row-locked (FOR SHARE) until it commits, so a concurrent revocation is ordered after this execution, never between check and commit. */
  tx?: Prisma.TransactionClient
): Promise<StandingAuthorityRevalidation> {
  const c = tx ?? db;
  const basis = await c.auditEvent.findFirst({
    where: { workspaceId: input.workspaceId, eventName: AUDIT_EVENTS.OWNER_APPROVAL_AUTO_HANDLED, entityId: input.subjectRef },
    orderBy: { occurredAt: "desc" },
    select: { payload: true },
  });
  const p = basis?.payload as { reason?: string; scope?: string; actionType?: string; amount?: number | null; riskClass?: string | null; businessId?: string | null; bound?: boolean } | null | undefined;
  if (!p || p.reason !== "standing_instruction_allow" || !p.scope || !p.actionType) return { status: "not_applicable" };
  let { actionType, businessId, amount } = { actionType: p.actionType, businessId: p.businessId ?? null, amount: p.amount ?? null };
  if (p.bound) {
    // Re-derived from the governed action as it stands now, not from what was recorded.
    const action = await c.ownerFinanceAction.findFirst({ where: { id: input.subjectRef, workspaceId: input.workspaceId }, select: { businessId: true, recommendationCode: true } });
    if (!action) return { status: "lapsed", reason: "needs_owner_approval", instructionId: null };
    actionType = action.recommendationCode; businessId = action.businessId; amount = UNKNOWN_AMOUNT;
  }
  const now = await evaluateStandingAuthority(
    { workspaceId: input.workspaceId, businessId, scope: p.scope, actionType, amount, riskClass: p.riskClass ?? null }, // an authority record without a recorded risk class fails closed
    tx ? ({ db: tx as unknown as OwnerLoadDeps["db"] } satisfies OwnerLoadDeps) : injected
  );
  if (now.outcome === "auto_allow") {
    if (tx && now.instructionId) {
      const held = await tx.$queryRaw<Array<{ id: string }>>`SELECT id FROM owner_standing_instruction WHERE id = ${now.instructionId}::uuid AND status = 'active' FOR SHARE`;
      if (held.length === 0) return { status: "lapsed", reason: "needs_owner_approval", instructionId: now.instructionId };
    }
    return { status: "valid", instructionId: now.instructionId };
  }
  return { status: "lapsed", reason: now.outcome === "forbidden" ? "forbidden" : "needs_owner_approval", instructionId: now.instructionId };
}
