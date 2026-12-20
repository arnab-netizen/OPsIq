/**
 * Owner Finance (Module 2) — outcome verification service.
 *
 * Records a real before/after verification for a finance action and classifies
 * it via the SHARED Module 1 `verifyOutcome` logic (never hardcoded). Workspace
 * ownership is enforced; the baseline is measured unless the owner reports one (provenance recorded).
 */
import { randomUUID } from "crypto";
import { db } from "@/lib/db";
import { FINANCE_INDEPENDENT_VERIFICATION_POLICY_KEY } from "@/services/governance/operating-policy.service";
import { SeparationOfDutyViolationError } from "@/services/owner-mode/owner-outcome-verification.service";
import { hasEligibleIndependentVerifier, type VerifierEligibilityDb } from "@/services/workspace/verifier-eligibility.service";
import { emitAuditEvent } from "@/infra/audit";
import { AUDIT_EVENTS } from "@/domain/constants/audit-events";
import { NotFoundError, ValidationError } from "@/infra/errors";
import { verifyOutcome } from "@/domain/founder-recovery/verification";
import {
  canRecordOutcome,
  resolveVerificationBaseline,
} from "@/domain/founder-recovery/verification-evidence";
import { baselineFindingInclude, financeMeasuredBaseline } from "./baseline.service";
import { resolveCurrentSnapshotId } from "@/services/owner-finance/snapshot.service";
import type { FinanceVerifyInput } from "@/domain/owner-finance/validation";
import { currentEffectiveFinancialSnapshotQuery } from "@/services/owner-finance/financial-snapshot-selection";
import { CURRENT_DIAGNOSIS_CYCLE_ORDER, currentEvidenceWhere } from "@/services/owner-spine/current-diagnosis-cycle";
import { financialPackageParticipants } from "@/services/owner-mode/financial-process-link.service";

/** Identities that ACTED in executing a finance action (moved it through its execution statuses), from audit records only — being assigned, or holding a supervisory role, is not participation and is never inferred. */
export async function resolveFinancialExecutionParticipants(
  client: Pick<typeof db, "auditEvent" | "delegatedTask">,
  workspaceId: string,
  actionId: string,
): Promise<Set<string>> {
  const ids = new Set<string>();
  const evts = await client.auditEvent.findMany({ where: { workspaceId, entityId: actionId, eventName: AUDIT_EVENTS.OWNER_FINANCE_ACTION_UPDATED }, select: { actorId: true, payload: true } });
  for (const e of evts) {
    const st = (e.payload as { status?: string } | null)?.status;
    if (e.actorId && (st === "in_progress" || st === "blocked" || st === "completed")) ids.add(e.actorId);
  }
  // Work delivered through delegated packages: every package participant took part in the execution as well.
  for (const id of await financialPackageParticipants(client as never, workspaceId, actionId)) ids.add(id);
  return ids;
}

export async function recordFinanceVerification(
  actionId: string,
  input: FinanceVerifyInput,
  actorId: string,
  workspaceId: string
) {
  const action = await db.ownerFinanceAction.findFirst({
    where: { id: actionId, workspaceId },
    include: baselineFindingInclude,
  });
  if (!action) throw new NotFoundError("OwnerFinanceAction", actionId);

  // An outcome is observable only once work has started (see verification-evidence.ts).
  if (!canRecordOutcome(action.status)) {
    throw new ValidationError("Start this action before recording its outcome.", {
      fieldErrors: [{ path: "status", message: `Outcome cannot be recorded while the action is ${action.status}` }],
    });
  }

  // Baseline provenance: measured by the diagnosis unless the owner reports a different value.
  const baseline = resolveVerificationBaseline(
    input.beforeValue,
    // Follows the snapshot amendment chain: a retracted value is never used as "measured".
    await financeMeasuredBaseline(action, workspaceId)
  );
  if (!baseline.ok) {
    throw new ValidationError(baseline.reason, {
      fieldErrors: [{ path: "beforeValue", message: baseline.reason }],
    });
  }

  const direction = input.targetDirection === "down" ? "down" : "up";
  const result = verifyOutcome({
    baselineValue: baseline.beforeValue,
    targetValue: input.targetValue ?? null,
    afterValue: input.afterValue,
    direction,
    disputed: input.disputed,
  });

  // Separation of duty (same policy as the outcome flow): the actor who completed the action cannot verify it
  // while another eligible verifier exists. With none (sole operator) the verification is recorded as
  // SELF_ATTESTED, never INDEPENDENT. An unknown completer (legacy action) establishes no independence.
  const recorderActorId = action.completedByActorId ?? null;
  // Anyone who took part in the execution (delegate, current or earlier assignee, whoever moved it through its execution statuses)
  // is not independent of it — a supervisor who participated is not independent merely because of their role.
  const participated = recorderActorId !== null && (await resolveFinancialExecutionParticipants(db, workspaceId, actionId)).has(actorId);
  let independence: "INDEPENDENT" | "SELF_ATTESTED" | null = null;
  let selfAttestReason: string | null = null;
  if (recorderActorId) {
    if (recorderActorId === actorId || participated) {
      if (await hasEligibleIndependentVerifier(db as unknown as VerifierEligibilityDb, workspaceId, actorId)) {
        throw new SeparationOfDutyViolationError();
      }
      independence = "SELF_ATTESTED";
      selfAttestReason = "SOLE_OPERATOR_NO_ELIGIBLE_VERIFIER";
    } else {
      independence = "INDEPENDENT";
    }
  }

  // Mandatory independent verification (owner-enforced OperatingPolicy). No override or solo-owner exception:
  // anything other than a distinct, known recorder is rejected.
  const mandatory = await db.operatingPolicy.findFirst({
    where: { workspaceId, policyKey: FINANCE_INDEPENDENT_VERIFICATION_POLICY_KEY, isActive: true, hardBlock: true },
    select: { id: true },
  });
  if (mandatory && independence !== "INDEPENDENT") {
    if (recorderActorId === actorId || participated) throw new SeparationOfDutyViolationError();
    throw new ValidationError("Independent verification is required and the completing actor of this action is unknown.", {
      fieldErrors: [{ path: "independence", message: "Independence cannot be established for this action" }],
    });
  }

  const verification = await db.ownerFinanceVerification.create({
    data: {
      id: randomUUID(),
      workspaceId,
      businessId: action.businessId,
      actionId,
      verificationMetric: action.verificationMetric,
      beforeValue: baseline.beforeValue,
      baselineSource: baseline.baselineSource,
      measuredBeforeValue: baseline.measuredBeforeValue,
      afterValue: input.afterValue,
      targetDirection: direction,
      targetValue: input.targetValue ?? null,
      status: result.status,
      confidence: action.confidence,
      evidence: [...(input.evidence ?? [result.reason]), baseline.provenanceNote],
      verifiedAt: input.afterValue === null ? null : new Date(),
      recordedByActorId: actorId,
      independence,
      selfAttestReason,
    },
  });

  await emitAuditEvent({
    eventName: AUDIT_EVENTS.OWNER_FINANCE_OUTCOME_VERIFIED,
    actorId,
    workspaceId,
    entityType: "OwnerFinanceVerification",
    entityId: verification.id,
    payload: {
      actionId,
      metric: action.verificationMetric,
      status: result.status,
      reachedTarget: result.reachedTarget,
      baselineSource: baseline.baselineSource,
      measuredBeforeValue: baseline.measuredBeforeValue,
      independence,
      selfAttestReason,
      completedByActorId: recorderActorId,
    },
  });

  // On verified success, trigger re-diagnosis from the causally-linked snapshot (best-effort).
  // Phase E fix: follow the latest cycle → cycle.snapshotId → current (non-superseded) version.
  if (result.reachedTarget) {
    try {
      let targetSnapshotId: string | undefined;
      // The business's CURRENT diagnosis cycle (latest evidence period; not the action's own cycle): an engaged action the latest
      // diagnosis no longer raises stays on an older cycle, and re-diagnosing that cycle's
      // snapshot would roll every finance surface back to stale data. Amendments still followed.
      const cycle = await db.ownerFinanceCycle.findFirst({
        where: { businessId: action.businessId, workspaceId, ...currentEvidenceWhere(new Date()) },
        orderBy: CURRENT_DIAGNOSIS_CYCLE_ORDER,
        select: { snapshotId: true },
      });
      if (cycle?.snapshotId) {
        targetSnapshotId = await resolveCurrentSnapshotId(cycle.snapshotId);
      }
      if (!targetSnapshotId) {
        const snap = await db.ownerFinancialSnapshot.findFirst(
          currentEffectiveFinancialSnapshotQuery({ workspaceId, businessId: action.businessId }, { id: true })
        );
        targetSnapshotId = snap?.id;
      }
      if (targetSnapshotId) {
        const { runFinanceDiagnosis } = await import("./diagnosis.service");
        const newCycle = await runFinanceDiagnosis(action.businessId, targetSnapshotId, actorId, workspaceId);
        await emitAuditEvent({
          eventName: AUDIT_EVENTS.OWNER_FINANCE_VERIFICATION_REASSESSMENT_TRIGGERED,
          actorId,
          workspaceId,
          entityType: "OwnerFinanceCycle",
          entityId: newCycle.id,
          payload: { trigger: "verification_success", triggerVerificationId: verification.id },
        });
      }
    } catch {
      // Re-diagnosis failure must not fail the verification record — advisory only.
    }
  }

  // Best-effort: record outcome signal + governed learning candidate.
  // Bridge failure must never fail the verification record itself.
  try {
    const { bridgeVerificationToLearning } = await import("./learning-bridge.service");
    await bridgeVerificationToLearning(verification.id, workspaceId, actorId);
  } catch {
    // non-fatal — verification is already persisted
  }

  return { verification, result };
}
