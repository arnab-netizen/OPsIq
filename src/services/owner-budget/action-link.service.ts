/* eslint-disable @typescript-eslint/no-explicit-any -- Prisma `db` proxy rows are untyped at the persistence boundary */
/**
 * Deep Action-System Linkage — persist budget plan advisory actions as owner
 * execution tasks, reusing the SHARED owner action lifecycle FSM
 * (`@/domain/founder-recovery/action-status`), the hash-chained audit ledger, and
 * the budget learning recorder. No parallel action engine is created.
 *
 * Idempotent: each generated action has a stable sourceKey; repeated reassessment
 * upserts/links the existing OPEN task instead of duplicating it. Completed/cancelled
 * tasks are never reopened. All reads/writes are workspace-scoped.
 */
import { randomUUID } from "crypto";
import { db } from "@/lib/db";
import type { Prisma } from "@/generated/prisma/client";
import { getBusiness } from "@/services/founder-recovery/business.service";
import { emitAuditEvent } from "@/infra/audit";
import { AUDIT_EVENTS } from "@/domain/constants/audit-events";
import { toAuditActor } from "@/domain/owner-budget/system-actor";
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from "@/infra/errors";
import { lockFinancialSource } from "@/services/owner-mode/financial-assignment-source.service";
import { hasEligibleIndependentVerifier, type VerifierEligibilityDb } from "@/services/workspace/verifier-eligibility.service";
import { SeparationOfDutyViolationError } from "@/services/owner-mode/owner-outcome-verification.service";
import {
  canTransition,
  isValidRecoveryStatus,
  requiresCompletionEvidence,
  type RecoveryActionStatus,
} from "@/domain/founder-recovery/action-status";
import { mapPlanActionToRow, OPEN_BUDGET_ACTION_STATUSES, classifyBudgetOutcome, budgetActionIntent } from "@/domain/owner-budget";
import type { UpdatedOwnerPlan } from "@/domain/owner-budget";
import { enforceOwnerActionGates, type OwnerGateAssessment } from "@/services/owner-mode/owner-action-gate.service";
import { cancelLinkedWork, completeLinkedWork, financialPackageParticipants, reassessAfterFinancialCancellation } from "@/services/owner-mode/financial-process-link.service";
import { assertFinancialExecutionAuthorised } from "@/services/owner-mode/financial-execution-guard.service";
import { closeOpenAssignmentForSource, followSourceAssignee } from "@/services/owner-mode/owner-action-assignment-lifecycle.service";
import { applyGuardedActionTransition, classifyActionRequest } from "@/services/owner-mode/owner-action-transition";

export interface SyncBudgetActionsInput {
  plan: UpdatedOwnerPlan;
  reassessmentId?: string | null;
  planSnapshotId?: string | null;
  periodId?: string | null;
  actorId: string;
}

export interface SyncBudgetActionsResult {
  created: number;
  linked: number;
  skipped: number;
}

/**
 * Persist/link the plan's generated actions as owner execution tasks. Upsert by
 * (workspaceId, businessId, sourceKey): create if new, refresh if an OPEN task
 * already exists, skip if it is already completed/cancelled.
 */
export async function syncBudgetActions(
  businessId: string,
  workspaceId: string,
  input: SyncBudgetActionsInput
): Promise<SyncBudgetActionsResult> {
  const actions = input.plan.generatedActions ?? [];
  let created = 0, linked = 0, skipped = 0;
  const auditQueue: Array<{ eventName: (typeof AUDIT_EVENTS)[keyof typeof AUDIT_EVENTS]; entityId: string; payload: Record<string, unknown> }> = [];

  await db.$transaction(async (tx: any) => {
    for (const a of actions) {
      const m = mapPlanActionToRow(a);
      const dueAt = new Date(Date.now() + m.reviewInDays * 86400000);
      const existing = await tx.ownerBudgetAction.findFirst({
        where: { workspaceId, businessId, sourceKey: m.sourceKey },
      });

      if (existing) {
        if (!OPEN_BUDGET_ACTION_STATUSES.has(existing.status)) {
          skipped++;
          continue;
        }
        // Refresh the live recommendation fields; preserve status/assignment/idempotency.
        await tx.ownerBudgetAction.update({
          where: { id: existing.id },
          data: {
            decisionType: m.decisionType,
            accountableRole: m.accountableRole,
            requiredProof: m.requiredProof,
            expectedFinancialImpact: m.expectedFinancialImpact,
            verificationMethod: m.verificationMethod,
            escalationPath: m.escalationPath,
            killRule: m.killRule,
            reviewInDays: m.reviewInDays,
            dueAt,
            reassessmentId: input.reassessmentId ?? existing.reassessmentId,
            planSnapshotId: input.planSnapshotId ?? existing.planSnapshotId,
            periodId: input.periodId ?? existing.periodId,
            updatedAt: new Date(),
          },
        });
        linked++;
        auditQueue.push({ eventName: AUDIT_EVENTS.OWNER_BUDGET_ACTION_LINKED, entityId: existing.id, payload: { businessId, sourceKey: m.sourceKey } });
      } else {
        const id = randomUUID();
        await tx.ownerBudgetAction.create({
          data: {
            id, workspaceId, businessId,
            periodId: input.periodId ?? null,
            reassessmentId: input.reassessmentId ?? null,
            planSnapshotId: input.planSnapshotId ?? null,
            sourceKey: m.sourceKey,
            title: m.title,
            decisionType: m.decisionType,
            accountableRole: m.accountableRole,
            dueAt,
            reviewInDays: m.reviewInDays,
            requiredProof: m.requiredProof,
            expectedFinancialImpact: m.expectedFinancialImpact,
            verificationMethod: m.verificationMethod,
            escalationPath: m.escalationPath,
            killRule: m.killRule,
            status: "proposed",
            createdBy: input.actorId,
            updatedAt: new Date(),
          },
        });
        created++;
        auditQueue.push({ eventName: AUDIT_EVENTS.OWNER_BUDGET_ACTION_CREATED, entityId: id, payload: { businessId, sourceKey: m.sourceKey, decisionType: m.decisionType } });
      }
    }
  });

  for (const ev of auditQueue) {
    await emitAuditEvent({ eventName: ev.eventName, ...toAuditActor(input.actorId), workspaceId, entityType: "OwnerBudgetAction", entityId: ev.entityId, payload: ev.payload });
  }

  return { created, linked, skipped };
}

export interface UpdateBudgetActionInput {
  status?: string;
  assignedTo?: string | null;
  completionNotes?: string | null;
  completionEvidence?: string[] | null;
  /** Outcome-learning inputs (recorded on completion). */
  expectedImpact?: number | null;
  actualImpact?: number | null;
  externalFactor?: boolean | null;
  ownerOverridden?: boolean | null;
}

/**
 * Update a persisted budget action through the shared owner FSM (workspace-scoped).
 * Completion requires evidence and feeds the budget learning/outcome recorder.
 */
export async function updateBudgetAction(
  actionId: string,
  input: UpdateBudgetActionInput,
  actorId: string,
  workspaceId: string,
  /** `deliveredByDelegatedWork`: the completion closes work done by delegated packages, so its result is a delegate's report (never an owner-recorded, learnable outcome). */
  opts: { expectedAssignee?: string; deliveredByDelegatedWork?: boolean } = {},
) {
  const action = await db.ownerBudgetAction.findFirst({ where: { id: actionId, workspaceId } });
  if (!action) throw new NotFoundError("OwnerBudgetAction", actionId);

  // The request's own fields — the action's, and the outcome inputs recorded beside it on completion. An
  // exact replay of what is recorded is a no-op; a completed or cancelled action's record (its outcome
  // included) is never rewritten (owner-action-transition.ts).
  const label = `budget-action:${action.title}`;
  const request = {
    status: input.status, assignedTo: input.assignedTo, completionNotes: input.completionNotes, completionEvidence: input.completionEvidence,
    expectedImpact: input.expectedImpact, actualImpact: input.actualImpact, externalFactor: input.externalFactor, ownerOverridden: input.ownerOverridden,
  };
  const recordedState = async (client: { fundedInitiativeOutcome: { findMany(a: unknown): Promise<Array<{ expectedImpact: number | null; actualImpact: number | null; note: string | null }>> } }, row: Record<string, unknown>) => {
    const outcomes = await client.fundedInitiativeOutcome.findMany({
      where: { workspaceId, businessId: action.businessId, initiativeLabel: label },
      select: { expectedImpact: true, actualImpact: true, note: true },
    });
    const mine = outcomes.map((o) => ({ o, n: parseOutcomeNote(o.note) })).find((x) => x.n?.actionId === actionId) ?? null;
    return {
      ...row,
      expectedImpact: mine?.o.expectedImpact ?? null,
      actualImpact: mine?.o.actualImpact ?? null,
      externalFactor: mine ? mine.n?.externalFactor ?? null : null,
      ownerOverridden: mine ? mine.n?.ownerOverridden ?? null : null,
    };
  };
  if (classifyActionRequest((await recordedState(db, action)) as typeof action & Record<string, unknown>, request) === "replay") return action;

  // Outcome inputs are recorded ONLY with the completion they describe (the learning loop's record). On any
  // other update they would be silently dropped while the call reported success — so they are refused.
  const outcomeSent = input.expectedImpact !== undefined || input.actualImpact !== undefined || input.externalFactor !== undefined || input.ownerOverridden !== undefined;
  if (outcomeSent && input.status !== "completed") {
    throw new ValidationError("Expected impact, actual impact, external factor and owner override are recorded only when completing a budget action (send them with status \"completed\").");
  }

  const data: Record<string, unknown> = {};
  const now = new Date();
  let completedNow = false;
  let cancelledNow = false;
  let gateAssessment: OwnerGateAssessment | null = null;

  if (input.status !== undefined) {
    if (!isValidRecoveryStatus(input.status)) throw new ValidationError(`Invalid budget action status: ${input.status}`);
    const from = action.status as RecoveryActionStatus;
    const to = input.status as RecoveryActionStatus;
    if (!canTransition(from, to)) throw new ValidationError(`Invalid budget action transition: ${from} → ${to}`);

    if (requiresCompletionEvidence(to)) {
      const notes = input.completionNotes ?? action.completionNotes;
      const evidence = input.completionEvidence ?? (Array.isArray(action.completionEvidence) ? action.completionEvidence : null);
      if (!notes || !evidence || evidence.length === 0) {
        throw new ValidationError("Completing a budget action requires completionNotes and completionEvidence.");
      }
      data.completedAt = now;
      completedNow = true;
    }

    // GAP-BUDGET-01 — a budget action is a material owner-domain (finance/spend) decision.
    // It MUST pass the centralized owner-action safety gate before a material transition
    // (in_progress/completed): cash safety, cashflow, compliance/professional-review and
    // do-not-repeat. Without this a budget action could be completed while the Jarvis gate
    // would 409-block the same transition on the owner-finance service. Registered in
    // material-gate-registry.ts so dropping this call fails CI.
    // Its intent comes from its business purpose, then its plan decision type (budgetActionIntent):
    // repricing a loss-making contract, protecting cash (freeze, defer, reduce) and collecting evidence are
    // never held back by the danger they respond to.
    gateAssessment = await enforceOwnerActionGates({
      workspaceId,
      businessId: action.businessId,
      actionId,
      domain: "finance",
      toStatus: to,
      intent: budgetActionIntent({ decisionType: action.decisionType, title: action.title }),
    });
    data.status = to;
    cancelledNow = to === "cancelled" && from !== "cancelled";
  }
  if (input.assignedTo !== undefined) data.assignedTo = input.assignedTo;
  if (input.completionNotes !== undefined) data.completionNotes = input.completionNotes;
  if (input.completionEvidence !== undefined) data.completionEvidence = input.completionEvidence;

  // Compare-and-set on the status the transition was validated against, atomically with its audit events,
  // the accepted gate assessment and — on completion — the outcome record and its INITIATIVE_CLOSED audit: a
  // double-submitted completion never records a second outcome (which would skew priorFailures), a partial
  // failure never leaves a completed action without its outcome, and a lost race with different outcome
  // inputs is a conflict, never reported as applied.
  const guarded = await applyGuardedActionTransition<typeof action>({
    model: "ownerBudgetAction", entity: "OwnerBudgetAction", actionId, workspaceId, expectedStatus: action.status, data, request,
    gateAssessment,
    ...(opts.expectedAssignee ? { expectedAssignee: opts.expectedAssignee } : {}),
    audits: (row) => [{
      eventName: AUDIT_EVENTS.OWNER_BUDGET_ACTION_UPDATED,
      actorId, workspaceId, entityType: "OwnerBudgetAction", entityId: actionId,
      payload: { businessId: action.businessId, status: row.status, previousStatus: action.status, changedFields: Object.keys(data) },
    }],
    compareRow: (tx, row) => recordedState(tx as never, row as unknown as Record<string, unknown>),
    // Feed the budget OUTCOME LEARNING LOOP on completion: compare expected vs actual, classify outcome +
    // cause + disposition + confidence impact (pure), persist a FundedInitiativeOutcome (same store), stamp
    // the action, and audit. A recommendation that has failed before is escalated/blocked, not blindly repeated.
    inTransaction: (completedNow || cancelledNow || input.assignedTo !== undefined || input.status !== undefined)
      ? async (tx, row) => {
          if (input.status !== undefined) await assertFinancialExecutionAuthorised(tx, { workspaceId, actionId, actorId, toStatus: input.status, delegateActorId: opts.expectedAssignee });
          if (input.assignedTo !== undefined && row.assignedTo !== action.assignedTo) {
            await followSourceAssignee(tx, { workspaceId, actorId, actionId, assignedTo: row.assignedTo ?? null });
          }
          if (!completedNow && !cancelledNow) return;
          // The authoritative action closing closes its open delegation in the same transaction (completion or cancellation).
          if (cancelledNow) {
            await closeOpenAssignmentForSource(tx, { workspaceId, actorId, actionId, outcome: "CANCELLED", note: "The action was cancelled." });
            await cancelLinkedWork(tx, { workspaceId, actorId, actionId, businessId: action.businessId });
            await reassessAfterFinancialCancellation(tx, { workspaceId, actorId, actionId, businessId: action.businessId });
            return;
          }
          await completeLinkedWork(tx, { workspaceId, actorId, actionId, evidenceRefs: Array.isArray(row.completionEvidence) ? (row.completionEvidence as unknown[]).filter((e): e is string => typeof e === "string") : [] });
          await closeOpenAssignmentForSource(tx, { workspaceId, actorId, actionId, outcome: "COMPLETED", note: "Completed through the action's own execution record." });
          const priorFailures = await tx.fundedInitiativeOutcome.count({
            where: { workspaceId, businessId: action.businessId, initiativeLabel: label, outcome: "FAILED" },
          });
          // A delegate reports only what was measured. The expectation, an override and an external-factor claim shape how the result is
          // judged, so they come from the owner/verifier, never from the person whose work is being judged.
          const delegated = opts.expectedAssignee !== undefined || opts.deliveredByDelegatedWork === true;
          const expectedImpact = !delegated && typeof input.expectedImpact === "number" ? input.expectedImpact : null;
          const actualImpact = typeof input.actualImpact === "number" ? input.actualImpact : null;
          // A delegate's own report of the result is evidence submitted, not a verified outcome: it is recorded UNVERIFIED (never learned
          // from) until a participant-independent verifier confirms it (verifyBudgetOutcome). An owner-recorded outcome keeps its rule.
          const delegateReported = delegated;
          const already = (await tx.fundedInitiativeOutcome.findMany({ where: { workspaceId, businessId: action.businessId, initiativeLabel: label }, select: { note: true } })).some((o) => parseOutcomeNote(o.note)?.actionId === actionId);
          if (already) return;
          const learning = classifyBudgetOutcome({
            outcomeVerified: actualImpact !== null && !delegateReported,
            expectedImpact,
            actualImpact,
            overridden: !delegated && input.ownerOverridden === true,
            externalFactor: !delegated && input.externalFactor === true,
            priorFailures,
          });
          await tx.fundedInitiativeOutcome.create({
            data: {
              id: randomUUID(), workspaceId, businessId: action.businessId,
              initiativeLabel: label,
              outcome: learning.outcome, nextStep: learning.nextStep,
              safeForLearning: learning.safeForLearning,
              expectedImpact, actualImpact,
              note: JSON.stringify({
                actionId, disposition: learning.disposition, confidenceImpact: learning.confidenceImpact, priorFailures, reason: learning.reason,
                verification: delegateReported ? { state: "DELEGATE_REPORTED", reportedBy: actorId } : { state: "OWNER_RECORDED", recordedBy: actorId }, completionNotes: input.completionNotes ?? null, externalFactor: delegated ? null : input.externalFactor ?? null, ownerOverridden: delegated ? null : input.ownerOverridden ?? null,
              }),
              createdBy: actorId, updatedAt: new Date(),
            },
          });
          const stamped = await tx.ownerBudgetAction.update({ where: { id: actionId }, data: { outcomeClass: learning.outcome } });
          await emitAuditEvent({
            eventName: AUDIT_EVENTS.OWNER_BUDGET_INITIATIVE_CLOSED,
            actorId, workspaceId, entityType: "OwnerBudgetAction", entityId: actionId,
            payload: { businessId: action.businessId, outcome: learning.outcome, disposition: learning.disposition, confidenceImpact: learning.confidenceImpact },
          }, tx);
          return stamped as typeof action;
        }
      : undefined,
  });
  const updated = guarded.row;
  return updated;
}

/** The fields of a budget outcome record's note this service reads back (null when unparseable). */
function parseOutcomeNote(note: string | null): { actionId?: string; verification?: { state?: string; reportedBy?: string }; externalFactor?: boolean | null; ownerOverridden?: boolean | null } | null {
  if (!note) return null;
  try {
    const v = JSON.parse(note) as Record<string, unknown>;
    return {
      actionId: typeof v.actionId === "string" ? v.actionId : undefined,
      verification: typeof v.verification === "object" && v.verification !== null ? (v.verification as { state?: string; reportedBy?: string }) : undefined,
      externalFactor: typeof v.externalFactor === "boolean" ? v.externalFactor : null,
      ownerOverridden: typeof v.ownerOverridden === "boolean" ? v.ownerOverridden : null,
    };
  } catch {
    return null;
  }
}

export async function listBudgetActions(workspaceId: string, businessId: string) {
  await getBusiness(businessId, workspaceId);
  const rows = (await db.ownerBudgetAction.findMany({ where: { workspaceId, businessId }, orderBy: { createdAt: "desc" } })) as Array<{ id: string; title: string; status: string } & Record<string, unknown>>;
  // The state of each completed action's outcome record (delegate-reported / owner-recorded / independently verified / self-attested),
  // read from the existing outcome store so the owner always sees what the recorded outcome actually is.
  const done = rows.filter((r) => r.status === "completed");
  const state = new Map<string, string>();
  if (done.length > 0) {
    const outs = (await db.fundedInitiativeOutcome.findMany({ where: { workspaceId, businessId, initiativeLabel: { in: done.map((r) => `budget-action:${r.title}`) } }, select: { note: true } })) as Array<{ note: string | null }>;
    for (const o of outs) { const n = parseOutcomeNote(o.note); if (n?.actionId && n.verification?.state) state.set(n.actionId, n.verification.state); }
  }
  return rows.map((r) => ({ ...r, outcomeVerification: state.get(r.id) ?? null }));
}

/** The finance and budget actions currently delegated to this user, with only the fields an executing delegate needs (no exposure or other financial data). */
export async function listMyDelegatedFinancialActions(workspaceId: string, userId: string) {
  const open = ["assigned", "in_progress", "blocked"];
  type Fin = { id: string; title: string; description: string; status: string; dueAt: Date | null; verificationMethod: string };
  type Bud = { id: string; title: string; status: string; dueAt: Date | null; requiredProof: string; verificationMethod: string };
  const [fin, bud] = await Promise.all([
    db.ownerFinanceAction.findMany({ where: { workspaceId, assignedTo: userId, status: { in: open } }, orderBy: { dueAt: "asc" }, select: { id: true, title: true, description: true, status: true, dueAt: true, verificationMethod: true } }) as Promise<Fin[]>,
    db.ownerBudgetAction.findMany({ where: { workspaceId, assignedTo: userId, status: { in: open } }, orderBy: { dueAt: "asc" }, select: { id: true, title: true, status: true, dueAt: true, requiredProof: true, verificationMethod: true } }) as Promise<Bud[]>,
  ]);
  return [
    ...fin.map((a) => ({ kind: "finance" as const, id: a.id, title: a.title, description: a.description, status: a.status, dueAt: a.dueAt, requiredProof: null as string | null, verificationMethod: a.verificationMethod })),
    ...bud.map((a) => ({ kind: "budget" as const, id: a.id, title: a.title, description: null as string | null, status: a.status, dueAt: a.dueAt, requiredProof: a.requiredProof, verificationMethod: a.verificationMethod })),
  ];
}

/**
 * Independent verification of a delegate-reported budget outcome. Reuses the existing outcome store and classifier: the recorded
 * UNVERIFIED outcome is re-classified with the verifier's measured impact. Distinct states are kept in the outcome's own note:
 * DELEGATE_REPORTED (evidence submitted) -> INDEPENDENTLY_VERIFIED, or SELF_ATTESTED when the only possible verifier took part in the
 * execution and no eligible independent verifier exists (never presented as independent). A participant is refused while an
 * independent verifier exists. Applied once (compare-and-set on the recorded row); learning is admitted only by the verified class.
 */
export async function verifyBudgetOutcome(actionId: string, input: { actualImpact: number; expectedImpact?: number }, actorId: string, workspaceId: string) {
  const action = await db.ownerBudgetAction.findFirst({ where: { id: actionId, workspaceId } });
  if (!action) throw new NotFoundError("OwnerBudgetAction", actionId);
  if (action.status !== "completed") throw new ValidationError("Only a completed budget action's outcome can be verified.");
  if (!Number.isFinite(input.actualImpact)) throw new ValidationError("A measured actual impact is required.");
  const label = `budget-action:${action.title}`;
  const rows = (await db.fundedInitiativeOutcome.findMany({ where: { workspaceId, businessId: action.businessId, initiativeLabel: label } })) as Array<{ id: string; outcome: string; note: string | null; expectedImpact: number | null }>;
  const row = rows.find((o) => parseOutcomeNote(o.note)?.actionId === actionId);
  if (!row) throw new NotFoundError("FundedInitiativeOutcome", actionId);
  const note = JSON.parse(row.note ?? "{}") as Record<string, unknown> & { verification?: { state?: string; reportedBy?: string } };
  if (note.verification?.state !== "DELEGATE_REPORTED") throw new ValidationError("This outcome is not awaiting independent verification.");

  const reportedBy: string | null = note.verification?.reportedBy ?? null;
  return db.$transaction(async (tx: Prisma.TransactionClient) => {
    // Decided inside the transaction, under locks in the fixed order  action row -> verifier membership  (the order the execution guard uses): a concurrent
    // verifier revocation waits and is judged on its committed result, and participants/independence are read against the same committed state.
    await lockFinancialSource(tx, workspaceId, actionId);
    const standing = await tx.$queryRaw<Array<{ id: string }>>`SELECT id FROM workspace_memberships WHERE workspace_id = ${workspaceId}::uuid AND user_id = ${actorId}::uuid AND is_active = true AND suspended_at IS NULL AND offboarded_at IS NULL FOR SHARE`;
    if (standing.length === 0) throw new ForbiddenError("You are no longer an active member of this workspace, so you cannot record this verification.");
    const participants = new Set<string>();
    if (reportedBy) participants.add(reportedBy);
    for (const e of await tx.auditEvent.findMany({ where: { workspaceId, entityId: actionId, eventName: AUDIT_EVENTS.OWNER_BUDGET_ACTION_UPDATED }, select: { actorId: true, payload: true } })) {
      const st = (e.payload as { status?: string } | null)?.status;
      if (e.actorId && (st === "in_progress" || st === "blocked" || st === "completed")) participants.add(e.actorId);
    }
    for (const id of await financialPackageParticipants(tx as never, workspaceId, actionId)) participants.add(id);
    let state: "INDEPENDENTLY_VERIFIED" | "SELF_ATTESTED" = "INDEPENDENTLY_VERIFIED";
    if (participants.has(actorId)) {
      if (await hasEligibleIndependentVerifier(tx as unknown as VerifierEligibilityDb, workspaceId, actorId)) throw new SeparationOfDutyViolationError();
      state = "SELF_ATTESTED";
    }
    const priorFailures = await tx.fundedInitiativeOutcome.count({ where: { workspaceId, businessId: action.businessId, initiativeLabel: label, outcome: "FAILED" } });
    const learning = classifyBudgetOutcome({ outcomeVerified: true, expectedImpact: input.expectedImpact ?? row.expectedImpact, actualImpact: input.actualImpact, externalFactor: note.externalFactor === true, overridden: note.ownerOverridden === true, priorFailures });
    const newNote = JSON.stringify({ ...note, disposition: learning.disposition, confidenceImpact: learning.confidenceImpact, reason: learning.reason, priorFailures, verification: { state, reportedBy: reportedBy ?? null, verifiedBy: actorId, verifiedAt: new Date().toISOString() } });
    const res = await tx.fundedInitiativeOutcome.updateMany({ where: { id: row.id, workspaceId, note: row.note, outcome: row.outcome }, data: { outcome: learning.outcome, nextStep: learning.nextStep, safeForLearning: learning.safeForLearning && state === "INDEPENDENTLY_VERIFIED", actualImpact: input.actualImpact, ...(input.expectedImpact !== undefined ? { expectedImpact: input.expectedImpact } : {}), note: newNote } });
    if (res.count !== 1) throw new ConflictError("This outcome was verified or changed concurrently; reload and retry.");
    await tx.ownerBudgetAction.update({ where: { id: actionId }, data: { outcomeClass: learning.outcome } });
    await emitAuditEvent({ eventName: AUDIT_EVENTS.OWNER_BUDGET_INITIATIVE_CLOSED, actorId, workspaceId, entityType: "OwnerBudgetAction", entityId: actionId, payload: { businessId: action.businessId, outcome: learning.outcome, verification: state, reportedBy: reportedBy ?? null } }, tx);
    return { outcome: learning.outcome, verification: state, safeForLearning: learning.safeForLearning && state === "INDEPENDENTLY_VERIFIED" };
  });
}
