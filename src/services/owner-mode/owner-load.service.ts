/**
 * Jarvis 360 Slice 4 — owner load-reduction service (DI).
 *
 * Persists owner standing instructions (owner-only, audited) and attention events,
 * and evaluates a request against the active standing instruction for its scope.
 * Reuses the pure rules in domain/owner-mode/owner-load (no duplicate logic).
 */

import { ForbiddenError } from "@/infra/errors";
import { emitAuditEvent, type AuditClient } from "@/infra/audit";
import { AUDIT_EVENTS } from "@/domain/constants/audit-events";
import { assertBusinessInWorkspace, type BusinessScopeDb } from "@/services/owner-mode/business-scope";
import {
  evaluateStandingInstruction,
  type StandingInstructionOutcome,
  type StandingInstructionRecord,
  type AttentionDisposition,
} from "@/domain/owner-mode/owner-load";

interface OwnerLoadDb extends BusinessScopeDb {
  ownerStandingInstruction: {
    create(args: { data: Record<string, unknown> }): Promise<{ id: string }>;
    findFirst(args: {
      where: { workspaceId: string; businessId?: string; scope: string; status: string };
      orderBy: { createdAt: "desc" };
    }): Promise<(StandingInstructionRecord & { id: string }) | null>;
    /** Compare-and-set status changes (only an `active` row is ever superseded or revoked). */
    updateMany?(args: { where: Record<string, unknown>; data: Record<string, unknown> }): Promise<{ count: number }>;
    findMany?(args: { where: Record<string, unknown>; select: { id: true } }): Promise<Array<{ id: string }>>;
  };
  ownerAttentionEvent: {
    create(args: { data: Record<string, unknown> }): Promise<{ id: string }>;
  };
}

export interface OwnerLoadDeps {
  db: OwnerLoadDb;
  now?: () => Date;
  /** Optional tx client — when provided, audit writes inside this service join the caller's transaction. */
  auditClient?: AuditClient;
}

async function resolveDefaultDeps(): Promise<OwnerLoadDeps> {
  const { db } = await import("@/lib/db");
  return { db: db as unknown as OwnerLoadDb };
}

export class StandingInstructionUnauthorizedError extends ForbiddenError {
  /** Domain-specific machine-readable code, preserved from the original contract (the HTTP `code` is the platform WORKSPACE_DENIED). */
  readonly domainCode = "STANDING_INSTRUCTION_UNAUTHORIZED";
  constructor() {
    super("WORKSPACE_DENIED", "Only an owner may create a standing instruction.");
    this.name = "StandingInstructionUnauthorizedError";
  }
}

export interface RecordStandingInstructionInput {
  workspaceId: string;
  /** Business this instruction governs (one workspace may hold many businesses). Validated server-side. */
  businessId?: string | null;
  actorId: string;
  actorIsOwner: boolean;
  scope: string;
  allowedActionTypes: string[];
  forbiddenActionTypes: string[];
  maxAmount?: number | null;
  riskClass: string;
  validUntil?: Date | null;
}

/**
 * Record an owner standing instruction. Owner-only; audited. A new instruction for the same scope (and business)
 * explicitly SUPERSEDES the active one(s) — status "superseded", never deleted — in the same transaction as its
 * own creation and audit, so exactly one instruction is ever active per scope and no change is unaudited.
 */
export async function recordStandingInstruction(input: RecordStandingInstructionInput, injected?: OwnerLoadDeps): Promise<void> {
  if (!input.actorIsOwner) throw new StandingInstructionUnauthorizedError();
  if (!input.scope.trim()) throw new Error("scope is required.");
  const deps = injected ?? (await resolveDefaultDeps());
  const businessId = input.businessId ?? null;
  // Server-side authority: a supplied businessId must belong to the workspace (rejects cross-workspace).
  if (businessId) await assertBusinessInWorkspace(deps.db, input.workspaceId, businessId);
  const now = (deps.now ?? (() => new Date()))();
  const write = async (d: OwnerLoadDb, audit: AuditClient | undefined) => {
    const prior = d.ownerStandingInstruction.findMany
      ? await d.ownerStandingInstruction.findMany({ where: { workspaceId: input.workspaceId, businessId, scope: input.scope, status: "active" }, select: { id: true } })
      : [];
    if (prior.length > 0 && d.ownerStandingInstruction.updateMany) {
      await d.ownerStandingInstruction.updateMany({ where: { id: { in: prior.map((p) => p.id) }, workspaceId: input.workspaceId, status: "active" }, data: { status: "superseded", updatedAt: now } });
    }
    const created = await d.ownerStandingInstruction.create({
      data: {
        workspaceId: input.workspaceId,
        businessId,
        scope: input.scope,
        allowedActionTypes: input.allowedActionTypes,
        forbiddenActionTypes: input.forbiddenActionTypes,
        maxAmount: input.maxAmount ?? null,
        riskClass: input.riskClass,
        status: "active",
        createdByUserId: input.actorId,
        validUntil: input.validUntil ?? null,
        updatedAt: now,
      },
    });
    for (const p of prior) {
      await emitAuditEvent({
        workspaceId: input.workspaceId,
        eventName: AUDIT_EVENTS.OWNER_STANDING_INSTRUCTION_SUPERSEDED,
        actorId: input.actorId,
        actorType: "user",
        entityType: "owner_standing_instruction",
        entityId: p.id,
        payload: { scope: input.scope, businessId, supersededBy: created.id },
      }, audit);
    }
    await emitAuditEvent({
      workspaceId: input.workspaceId,
      eventName: AUDIT_EVENTS.OWNER_STANDING_INSTRUCTION_RECORDED,
      actorId: input.actorId,
      actorType: "user",
      entityType: "owner_standing_instruction",
      entityId: input.scope,
      payload: { scope: input.scope, riskClass: input.riskClass, businessId, instructionId: created.id, supersedes: prior.map((p) => p.id) },
    }, audit);
  };
  const tx = (deps.db as unknown as { $transaction?: <T>(fn: (c: OwnerLoadDb & AuditClient) => Promise<T>) => Promise<T> }).$transaction;
  if (typeof tx === "function") await tx.call(deps.db, (c) => write(c, c));
  else await write(deps.db, deps.auditClient);
}

/**
 * Revoke an active standing instruction (owner-only). The row is kept with status "revoked" and the revocation
 * is audited with its reason; later resolution and queued-work revalidation treat it as no authority.
 * Idempotent: revoking an already-revoked/superseded instruction changes nothing. Workspace-scoped.
 */
export async function revokeStandingInstruction(
  input: { workspaceId: string; instructionId: string; actorId: string; actorIsOwner: boolean; reason?: string },
  injected?: OwnerLoadDeps
): Promise<{ revoked: boolean }> {
  if (!input.actorIsOwner) throw new StandingInstructionUnauthorizedError();
  const deps = injected ?? (await resolveDefaultDeps());
  const upd = deps.db.ownerStandingInstruction.updateMany;
  if (!upd) throw new Error("Standing-instruction revocation is unavailable on this client.");
  const now = (deps.now ?? (() => new Date()))();
  let revoked = false;
  const run = async (d: OwnerLoadDb, audit: AuditClient | undefined) => {
    const r = await d.ownerStandingInstruction.updateMany!({ where: { id: input.instructionId, workspaceId: input.workspaceId, status: "active" }, data: { status: "revoked", updatedAt: now } });
    revoked = r.count > 0;
    if (!revoked) return;
    await emitAuditEvent({
      workspaceId: input.workspaceId,
      eventName: AUDIT_EVENTS.OWNER_STANDING_INSTRUCTION_REVOKED,
      actorId: input.actorId,
      actorType: "user",
      entityType: "owner_standing_instruction",
      entityId: input.instructionId,
      payload: { reason: input.reason ?? null },
    }, audit);
  };
  const tx = (deps.db as unknown as { $transaction?: <T>(fn: (c: OwnerLoadDb & AuditClient) => Promise<T>) => Promise<T> }).$transaction;
  if (typeof tx === "function") await tx.call(deps.db, (c) => run(c, c));
  else await run(deps.db, deps.auditClient);
  return { revoked };
}

/** The outcome of a request against the active standing instruction for its scope, with the instruction that decided it
 *  (null when none applied) so the authority basis can be recorded and later revalidated. A businessId narrows to that
 *  business's instructions only. */
export async function evaluateStandingAuthority(
  input: { workspaceId: string; businessId?: string | null; scope: string; actionType: string; amount?: number | null; riskClass?: string | null },
  injected?: OwnerLoadDeps
): Promise<{ outcome: StandingInstructionOutcome; instructionId: string | null }> {
  const deps = injected ?? (await resolveDefaultDeps());
  const now = (deps.now ?? (() => new Date()))();
  const where = input.businessId
    ? { workspaceId: input.workspaceId, businessId: input.businessId, scope: input.scope, status: "active" }
    : { workspaceId: input.workspaceId, scope: input.scope, status: "active" };
  const instr = await deps.db.ownerStandingInstruction.findFirst({
    where,
    orderBy: { createdAt: "desc" },
  });
  return {
    outcome: evaluateStandingInstruction(instr, { scope: input.scope, actionType: input.actionType, amount: input.amount ?? null, riskClass: input.riskClass ?? null, now }),
    instructionId: instr?.id ?? null,
  };
}

export async function evaluateRequestAgainstStandingInstructions(
  input: { workspaceId: string; businessId?: string | null; scope: string; actionType: string; amount?: number | null },
  injected?: OwnerLoadDeps
): Promise<StandingInstructionOutcome> {
  return (await evaluateStandingAuthority(input, injected)).outcome;
}

/** Record an attention event with its disposition (for the owner attention budget). */
export async function recordAttentionEvent(
  input: {
    workspaceId: string;
    eventType: string;
    severity: string;
    disposition: AttentionDisposition;
    ownerDecisionRequired: boolean;
    handledByOpsIQ: boolean;
    sourceRef?: string;
  },
  injected?: OwnerLoadDeps
): Promise<void> {
  const deps = injected ?? (await resolveDefaultDeps());
  await deps.db.ownerAttentionEvent.create({
    data: {
      workspaceId: input.workspaceId,
      eventType: input.eventType,
      severity: input.severity,
      disposition: input.disposition,
      ownerDecisionRequired: input.ownerDecisionRequired,
      handledByOpsIQ: input.handledByOpsIQ,
      sourceRef: input.sourceRef ?? null,
    },
  });
  await emitAuditEvent(
    {
      workspaceId: input.workspaceId,
      eventName: AUDIT_EVENTS.OWNER_ATTENTION_EVENT_RECORDED,
      actorType: "system",
      entityType: "owner_attention_event",
      entityId: input.eventType,
      payload: { disposition: input.disposition, severity: input.severity },
    },
    deps.auditClient,
  );
}
