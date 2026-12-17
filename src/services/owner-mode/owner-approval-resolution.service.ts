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
import { exposureCentsFromCostEstimate } from "@/domain/owner-mode/approval-execution-binding";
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

/** Exposure that is unknown can never pass an amount-capped instruction (unknown is not zero). */
const UNKNOWN_AMOUNT = Number.MAX_VALUE;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type SubjectKind = "finance" | "budget" | "process";
interface BoundSubject { kind: SubjectKind; businessId: string; actionType: string; scopePrefix: string; exposureCents: bigint | null }
type SubjectReader = Pick<Prisma.TransactionClient, "ownerFinanceAction" | "ownerBudgetAction" | "processExecutionTask">;

/** Minor units from a recorded decimal cost; null = unknown. Malformed/negative recorded values are treated as unknown, never as zero. */
function centsFromCost(cost: { toString(): string } | null | undefined): bigint | null {
  try { return exposureCentsFromCostEstimate(cost ?? null); } catch { return null; }
}

/**
 * The governed record behind a subject, read from THIS workspace only. Its business, action type and AUTHORITATIVE exposure come from
 * the record itself, never from the caller: finance/budget actions carry an owner-recorded exposure (null = unknown), a process task
 * carries its server-recorded costEstimate.
 */
async function loadBoundSubject(c: SubjectReader, workspaceId: string, subjectRef: string): Promise<BoundSubject | null> {
  if (UUID_RE.test(subjectRef)) {
    const fin = await c.ownerFinanceAction.findFirst({ where: { id: subjectRef, workspaceId }, select: { businessId: true, recommendationCode: true, exposureCents: true } });
    if (fin) return { kind: "finance", businessId: fin.businessId, actionType: fin.recommendationCode, scopePrefix: "finance.", exposureCents: fin.exposureCents ?? null };
    const bud = await c.ownerBudgetAction.findFirst({ where: { id: subjectRef, workspaceId }, select: { businessId: true, decisionType: true, exposureCents: true } });
    if (bud) return { kind: "budget", businessId: bud.businessId, actionType: bud.decisionType, scopePrefix: "budget.", exposureCents: bud.exposureCents ?? null };
  }
  const t = await c.processExecutionTask.findFirst({ where: { workspaceId, taskKey: subjectRef }, select: { businessId: true, executionRoute: true, costEstimate: true } });
  if (t && t.businessId) return { kind: "process", businessId: t.businessId, actionType: t.executionRoute, scopePrefix: "process.", exposureCents: centsFromCost(t.costEstimate) };
  return null;
}

const amountOf = (cents: bigint | null): number => (cents === null ? UNKNOWN_AMOUNT : Number(cents) / 100);

/**
 * Standing authority for a subject is bound to the governed action itself, never to the caller's description: the action must exist in
 * THIS workspace, its business and action type come from its own record (a caller's differing claim is refused), the policy scope must
 * belong to the action's domain, and the amount evaluated against the instruction's ceiling is the action's AUTHORITATIVE exposure
 * (unknown when none is recorded). A caller-supplied amount is ignored.
 */
async function bindToGovernedAction(input: ResolveOwnerApprovalInput): Promise<ResolveOwnerApprovalInput & { _exposure: bigint | null; _kind: SubjectKind }> {
  const subject = await loadBoundSubject(db as unknown as SubjectReader, input.workspaceId, input.subjectRef!);
  if (!subject) throw new ValidationError("The subject is not a governed action in this workspace.");
  if (input.businessId && input.businessId !== subject.businessId) throw new ValidationError("The subject belongs to a different business.");
  if (input.actionType !== subject.actionType) throw new ValidationError("The action type does not match the governed action.");
  if (!input.scope.startsWith(subject.scopePrefix)) throw new ValidationError("The standing-policy scope does not cover this action's domain.");
  return { ...input, businessId: subject.businessId, actionType: subject.actionType, amount: amountOf(subject.exposureCents), _exposure: subject.exposureCents, _kind: subject.kind };
}

const EXPOSURE_MAX = BigInt(1_000_000_000_000);
const FINAL_STATUSES = new Set(["completed", "cancelled"]);
/**
 * Record the AUTHORITATIVE financial exposure of a finance or budget action. Owner-only (active owner membership of this workspace),
 * workspace- and status-guarded (a final action is never mutated), audited atomically, idempotent for an identical value. This is the only
 * writer of the exposure columns: nothing a requester declares can establish or lower it.
 */
export async function recordGovernedActionExposure(input: { workspaceId: string; actorId: string; kind: "finance" | "budget"; actionId: string; exposureCents: number | bigint; sessionId?: string | null }): Promise<{ changed: boolean; exposureCents: bigint }> {
  const cents = BigInt(input.exposureCents);
  if (cents < BigInt(0) || cents > EXPOSURE_MAX) throw new ValidationError("The exposure is out of range.");
  if (!UUID_RE.test(input.actionId)) throw new ValidationError("The subject is not a governed action in this workspace.");
  { const { assertPrivilegedAssurance } = await import("@/services/auth/privileged-mfa-policy"); await assertPrivilegedAssurance({ workspaceId: input.workspaceId, userId: input.actorId, sessionId: input.sessionId ?? null }); }
  return db.$transaction(async (tx: Prisma.TransactionClient) => {
    const owner = await tx.workspaceMembership.findFirst({ where: { workspaceId: input.workspaceId, userId: input.actorId, role: "owner", isActive: true, suspendedAt: null, offboardedAt: null }, select: { id: true } });
    if (!owner) throw new ValidationError("Only the workspace owner can record a financial exposure.");
    const row = input.kind === "finance"
      ? await tx.ownerFinanceAction.findFirst({ where: { id: input.actionId, workspaceId: input.workspaceId }, select: { id: true, businessId: true, status: true, exposureCents: true } })
      : await tx.ownerBudgetAction.findFirst({ where: { id: input.actionId, workspaceId: input.workspaceId }, select: { id: true, businessId: true, status: true, exposureCents: true } });
    if (!row) throw new ValidationError("The subject is not a governed action in this workspace.");
    if (FINAL_STATUSES.has(row.status)) throw new ValidationError("A completed or cancelled action's record is final.");
    if (row.exposureCents === cents) return { changed: false, exposureCents: cents };
    const data = { exposureCents: cents, exposureRecordedBy: input.actorId, exposureRecordedAt: new Date() };
    const where = { id: input.actionId, workspaceId: input.workspaceId, status: row.status };
    const written = input.kind === "finance" ? await tx.ownerFinanceAction.updateMany({ where, data }) : await tx.ownerBudgetAction.updateMany({ where, data });
    if (written.count !== 1) throw new ValidationError("The action changed while the exposure was being recorded; reload and retry.");
    await emitAuditEvent({ workspaceId: input.workspaceId, actorId: input.actorId, eventName: AUDIT_EVENTS.OWNER_ACTION_EXPOSURE_RECORDED, entityType: input.kind === "finance" ? "OwnerFinanceAction" : "OwnerBudgetAction", entityId: input.actionId,
      payload: { businessId: row.businessId, previousExposureCents: row.exposureCents === null ? null : row.exposureCents.toString(), exposureCents: cents.toString() } }, tx);
    return { changed: true, exposureCents: cents };
  });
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
          ...(input.subjectRef ? { subjectRef: input.subjectRef, instructionId, businessId: input.businessId ?? null, actionType: input.actionType, riskClass: input.riskClass, bound: true, subjectKind: (input as { _kind?: SubjectKind })._kind ?? null, exposureCents: (input as { _exposure?: bigint | null })._exposure == null ? null : String((input as { _exposure?: bigint | null })._exposure) } : {}),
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
    // Re-derived from the governed action as it stands now, not from what was recorded: a record that is gone, or whose authoritative
    // exposure changed since the decision (a materially different action), no longer carries the decision's authority.
    const subject = await loadBoundSubject(c as unknown as SubjectReader, input.workspaceId, input.subjectRef);
    if (!subject) return { status: "lapsed", reason: "needs_owner_approval", instructionId: null };
    const recorded = (p as { exposureCents?: string | null }).exposureCents ?? null;
    if ((subject.exposureCents === null ? null : subject.exposureCents.toString()) !== recorded) return { status: "lapsed", reason: "needs_owner_approval", instructionId: null };
    actionType = subject.actionType; businessId = subject.businessId; amount = amountOf(subject.exposureCents);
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
