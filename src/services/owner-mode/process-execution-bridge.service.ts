/**
 * Process-Correction Execution Bridge — persistence service (PASS 20).
 *
 * Persists the governed execution routes produced by the pure domain bridge as ProcessExecutionTask rows,
 * reads them back, and drives governed completion. This is the app-layer that closes the Level-3 loop: a
 * cockpit diagnosis becomes a tracked task with an owner, approval level, required evidence, a completion
 * state, and — on completion — a governed reassessment (did the correction actually work?).
 *
 * Governed + safe (enforced here, in code):
 *   - Idempotent: one row per (workspaceId, taskKey); re-persisting an unchanged route is a no-op.
 *   - Owner-approval tasks can NEVER be auto-completed or completed by a non-owner.
 *   - Evidence-required routes cannot COMPLETE without evidence; a fake-completion guard
 *     (verification-engine.detectFakeCompletion) blocks "done, no evidence, no notes".
 *   - MONITOR_ONLY / BLOCK routes cannot be completed.
 *   - AUDIT-01: every mutation writes its audit event in the same transaction.
 *   - Completing a correction/SOP/training/reassessment task opens a governed reassessment (idempotent).
 */

import { financialLinkRefusal, isFinancialLinkIdentity } from "@/services/owner-mode/financial-process-link.service";
import { assertTaskKeyNotFinancialSource } from "@/services/owner-mode/financial-execution-guard.service";
import { recordProductEvent } from "@/services/analytics/product-events.service";
import { emitAuditEvent , type AuditClient } from "@/infra/audit";
import { AUDIT_EVENTS } from "@/domain/constants/audit-events";
import { detectFakeCompletion } from "@/services/execution/verification-engine";
import { BadRequestError } from "@/infra/errors";
import { approvalBindingHash, evaluateApprovalBinding, exposureCentsFromCostEstimate } from "@/domain/owner-mode/approval-execution-binding";
import type { BridgedExecutionRoute, ProcessExecutionBridgeAnalysis, ExecutionRoute } from "@/domain/owner-mode/process-execution-bridge";

interface TaskRow {
  id: string; workspaceId: string; businessId: string | null; taskKey: string; sourceFamily: string; sourceFindingKey: string;
  executionRoute: string; actionOwner: string; approvalLevel: string; status: string;
  requiredEvidence: string[]; evidenceRefs: string[]; completionCriteria: string; reassessmentTrigger: string;
  riskIfIgnored: string; ownerVisibleSummary: string; severity: string; priorityRank: number; notes: string | null;
  completedByUserId: string | null; completedByRole: string | null; completedAt: Date | null; reassessmentId: string | null;
  // Phase 3 fields
  outcomeId: string | null;
  outcomeRecordedAt: Date | null;
  acknowledgedAt: Date | null;
  workStartedAt: Date | null;
  // G3: Startup link fields
  linkedStartupSessionId: string | null;
  linkedStartupBlueprintId: string | null;
  linkedStartupPlanId: string | null;
  // Plan fields used to ground a measured outcome (baseline/target are persisted on the task, never caller-supplied)
  baselineMetricName?: string | null;
  baselineValue?: number | null;
  targetMetricName?: string | null;
  targetValue?: number | null;
  // Approval-to-execution binding (additive columns; NULL on legacy rows)
  costEstimate?: { toString(): string } | null;
  approvedExposureCents?: bigint | null;
  approvedAt?: Date | null;
  approvedByUserId?: string | null;
  approvalBindingHash?: string | null;
  /** Row version: every writer bumps it, so a write validated against an older read is refused. */
  updatedAt?: Date;
}
interface ProgressDelegate {
  create(a: { data: Record<string, unknown> }): Promise<{ id: string }>;
}
interface PETDelegate {
  findFirst(a: { where: Record<string, unknown>; select?: Record<string, boolean> }): Promise<TaskRow | null>;
  findMany(a: { where: Record<string, unknown>; orderBy?: Record<string, unknown>; take?: number }): Promise<TaskRow[]>;
  create(a: { data: Record<string, unknown> }): Promise<{ id: string }>;
  updateMany(a: { where: Record<string, unknown>; data: Record<string, unknown> }): Promise<{ count: number }>;
}
interface OwnerBusinessDelegate {
  findFirst(a: { where: { id: string; workspaceId: string }; select?: { id: true } }): Promise<{ id: string } | null>;
}
/**
 * Minimal delegate for in-transaction approval fingerprint verification.
 * Exposes updateMany (Pattern A: acquires exclusive row lock) rather than findFirst (read-only).
 * The WHERE fields are the only fields needed to close the concurrency race.
 */
interface StartupDecisionFingerprintDelegate {
  updateMany(a: {
    where: {
      id: string;
      workspaceId: string;
      supersededById: null;
      packageHashSha256?: string;
    };
    data: { workspaceId: string };
  }): Promise<{ count: number }>;
}
interface PETTx {
  processExecutionTask: Pick<PETDelegate, "create" | "updateMany" | "findFirst">;
  processExecutionTaskProgress: ProgressDelegate;
  auditEvent: AuditClient["auditEvent"];
  /**
   * Used only by the startup execution fingerprint guard inside the mutation transaction.
   * Provided by the Prisma tx client at runtime; test mocks should stub this when testing
   * the STARTUP_MODE START/DELEGATE paths with full concurrency coverage.
   */
  startupOwnerDecision: StartupDecisionFingerprintDelegate;
}
export interface ProcessBridgeDb extends PETTx {
  processExecutionTask: PETDelegate;
  processExecutionTaskProgress: ProgressDelegate;
  /** Workspace-scoped business lookup — validates a supplied businessId belongs to the workspace (PASS 25). */
  ownerBusiness: OwnerBusinessDelegate;
  /** Optional (absent in narrow unit-test doubles): the approval-request ledger consulted before work starts. */
  ownerApprovalRequest?: { findFirst(a: { where: Record<string, unknown>; orderBy?: Record<string, unknown>; select?: Record<string, boolean> }): Promise<{ status: string; amountCents: bigint | null; businessId?: string; actionDomain?: string | null; requestedBy?: string; decidedById?: string | null } | null> };
  $transaction<T>(fn: (tx: PETTx) => Promise<T>): Promise<T>;
}
export interface ProcessBridgeDeps {
  db: ProcessBridgeDb;
  uuid: () => string;
  now: () => Date;
}

async function resolveDefaultDeps(): Promise<ProcessBridgeDeps> {
  const { db } = await import("@/lib/db");
  const { randomUUID } = await import("crypto");
  return { db: db as unknown as ProcessBridgeDb, uuid: () => randomUUID(), now: () => new Date() };
}

/** Routes whose COMPLETION requires evidence (a governed, evidence-backed close). */
const EVIDENCE_REQUIRED_ROUTES: ReadonlySet<ExecutionRoute> = new Set([
  "CREATE_CORRECTION_TASK", "CREATE_SOP_CHECKLIST_TASK", "CREATE_TRAINING_TASK", "CREATE_EVIDENCE_REQUEST",
  "CREATE_OWNER_APPROVAL_TASK", "CREATE_MANAGER_TASK", "CREATE_STAFF_TASK", "CREATE_REASSESSMENT_TASK",
]);
/** Routes that cannot be completed at all (nothing to close). */
const NON_COMPLETABLE_ROUTES: ReadonlySet<ExecutionRoute> = new Set(["MONITOR_ONLY", "BLOCK_UNSAFE_ACTION"]);
/** Routes that, once completed, open a governed reassessment (did the correction actually work?). */
const REASSESSMENT_ON_COMPLETE: ReadonlySet<ExecutionRoute> = new Set([
  "CREATE_CORRECTION_TASK", "CREATE_SOP_CHECKLIST_TASK", "CREATE_TRAINING_TASK", "CREATE_REASSESSMENT_TASK",
]);

export interface PersistResult { created: number; updated: number; deduped: number }

/**
 * Persist the bridge analysis. One ProcessExecutionTask per route, idempotent on (workspaceId, taskKey):
 * a new route is created; a changed route (route/owner/approval/evidence) is updated; an unchanged route is a
 * no-op. Never mutates a task already COMPLETED. Atomic audit on every write.
 */
export async function persistProcessExecutionRoutes(
  workspaceId: string,
  analysis: ProcessExecutionBridgeAnalysis,
  actorId: string | null,
  injected?: ProcessBridgeDeps,
): Promise<PersistResult> {
  const deps = injected ?? (await resolveDefaultDeps());
  let created = 0, updated = 0, deduped = 0;
  for (const r of analysis.routes) {
    if (r.workspaceId !== workspaceId) continue; // isolation: never persist another workspace's route
    // A route keyed by a governed finance/budget action id never becomes a process task (shared id namespace; canonical financial controls).
    await assertTaskKeyNotFinancialSource(deps.db as never, workspaceId, r.taskKey);
    const existing = await deps.db.processExecutionTask.findFirst({ where: { workspaceId, taskKey: r.taskKey } });
    // Never disturb a task the owner has already advanced: once it leaves PROPOSED (started, approved, rejected,
    // delegated, blocked, parked for data, or completed) the persisted row is authoritative. Re-materialising the
    // recomputed bridge over it would silently clobber an owner-driven transition (e.g. reset a delegate's owner).
    if (existing && existing.status !== "PROPOSED") { deduped++; continue; }
    // The financial-action family and key namespace belong to financial-process-link.service alone: a recomputed finding can never create or
    // rewrite a task that claims to be a governed finance/budget action's work.
    if (isFinancialLinkIdentity(r.sourceFamily, r.taskKey)) { deduped++; continue; }
    const changed = !existing
      || existing.executionRoute !== r.executionRoute || existing.actionOwner !== r.actionOwner
      || existing.approvalLevel !== r.approvalLevel || existing.ownerVisibleSummary !== r.ownerVisibleSummary
      || JSON.stringify(existing.requiredEvidence) !== JSON.stringify(r.requiredEvidence)
      // D1 fix: a row created before businessId-threading existed (or whose owning business
      // changed) must be recognised as changed so the re-sync below actually persists the correct
      // businessId. Without this comparison a NULL/stale businessId sticks forever — the exact
      // mechanism behind the confirmed cross-business leak for legacy PROCESS_CORRECTION /
      // SOP_CHECKLIST / TRAINING rows.
      || existing.businessId !== r.businessId;
    if (existing && !changed) { deduped++; continue; }
    const now = deps.now();
    const id = existing?.id ?? deps.uuid();
    await deps.db.$transaction(async (tx) => {
      const data = routeToData(r, workspaceId, now);
      if (existing) {
        await tx.processExecutionTask.updateMany({ where: { workspaceId, taskKey: r.taskKey }, data });
      } else {
        await tx.processExecutionTask.create({ data: { id, createdAt: now, status: "PROPOSED", ...data } });
      }
      await emitAuditEvent({ workspaceId, eventName: AUDIT_EVENTS.OWNER_PROCESS_EXECUTION_TASK_UPSERTED, actorId: actorId ?? undefined, actorType: actorId ? "user" : "system", entityType: "process_execution_task", entityId: id, payload: { taskKey: r.taskKey, executionRoute: r.executionRoute, actionOwner: r.actionOwner, approvalLevel: r.approvalLevel, sourceFindingKey: r.sourceFindingKey }, visibility: "internal" }, tx);
    });
    if (existing) updated++; else created++;
  }
  return { created, updated, deduped };
}

/**
 * Generated CASH_PROFIT data-request findings. Each one asks the owner for data; once the authoritative bridge
 * stops emitting it, the request has been satisfied (or no longer applies) and the persisted task is obsolete.
 */
const RETIRABLE_DATA_GAP_FINDING_KEYS = ["PROFIT_DATA_INSUFFICIENT", "MISSING_UNIT_ECONOMICS"] as const;
/** Only a task the owner has not touched. NEEDS_DATA / IN_PROGRESS / APPROVED / etc. are owner-driven and never auto-retired. */
const RETIRABLE_STATUS = "PROPOSED";
export const DATA_GAP_RETIRED_REASON = "SOURCE_FINDING_NO_LONGER_ACTIVE";

export interface RetireResult { cancelled: number }

/**
 * Lifecycle reconciliation for generated data-gap tasks. persistProcessExecutionRoutes only ever visits routes
 * that are CURRENT, so a task created for a route that has since disappeared is never touched and would stay in
 * the owner's lifecycle forever. This retires such a task to the existing terminal status CANCELLED (row and
 * history preserved, never deleted) when ALL hold: it is a CASH_PROFIT data-gap route of THIS business, it is
 * still PROPOSED (the owner has not acted on it), and the authoritative current analysis no longer emits its
 * taskKey. The persistence layer never judges whether data is sufficient — it only asks whether the current
 * bridge still emits the task. `cashProfitEvaluated` must be true only when the caller actually computed the
 * cash/profit layer for this business (otherwise absence proves nothing and nothing is retired).
 * Compare-and-set on status + atomic system audit event; a repeat run finds nothing to do.
 */
export async function retireResolvedDataGapTasks(
  workspaceId: string,
  businessId: string,
  analysis: ProcessExecutionBridgeAnalysis | null,
  opts: { cashProfitEvaluated: boolean; triggeredByUserId?: string | null },
  injected?: ProcessBridgeDeps,
): Promise<RetireResult> {
  if (!opts.cashProfitEvaluated || !analysis || !businessId) return { cancelled: 0 };
  const deps = injected ?? (await resolveDefaultDeps());
  const activeKeys = new Set(analysis.routes.filter((r) => r.workspaceId === workspaceId).map((r) => r.taskKey));
  let candidates: TaskRow[];
  try {
    candidates = await deps.db.processExecutionTask.findMany({
      where: {
        workspaceId, businessId, isFixtureRecord: false,
        sourceFamily: "CASH_PROFIT", executionRoute: "CREATE_MISSING_DATA_TASK",
        sourceFindingKey: { in: [...RETIRABLE_DATA_GAP_FINDING_KEYS] },
        status: RETIRABLE_STATUS,
      },
      take: 200,
    });
  } catch (e) {
    if (e && typeof e === "object" && (e as { code?: string }).code === "P2021") return { cancelled: 0 };
    throw e;
  }
  let cancelled = 0;
  for (const t of candidates) {
    if (activeKeys.has(t.taskKey)) continue;
    const now = deps.now();
    const applied = await deps.db.$transaction(async (tx) => {
      const res = await tx.processExecutionTask.updateMany({
        where: { id: t.id, workspaceId, businessId, status: RETIRABLE_STATUS },
        data: { status: "CANCELLED", updatedAt: now },
      });
      if (res.count !== 1) return false; // lost a race to an owner action: never override it
      await emitAuditEvent({ workspaceId, eventName: AUDIT_EVENTS.OWNER_PROCESS_EXECUTION_TASK_TRANSITIONED, actorId: undefined, actorType: "system", entityType: "process_execution_task", entityId: t.id, payload: {
            taskKey: t.taskKey, sourceFindingKey: t.sourceFindingKey, businessId,
            action: "SYSTEM_RETIRE_RESOLVED_DATA_GAP", fromStatus: t.status, toStatus: "CANCELLED",
            reason: DATA_GAP_RETIRED_REASON,
            note: "The authoritative source finding is no longer active; the requested data is now sufficient or no longer applies.",
            triggeredByUserId: opts.triggeredByUserId ?? null,
          }, visibility: "internal" }, tx);
      return true;
    });
    if (applied) cancelled++;
  }
  return { cancelled };
}

/**
 * Post-diagnosis re-evaluation (adaptive rule): after a Finance diagnosis changes the evidence, recompute the
 * authoritative bridge for that business and retire generated data-gap tasks it no longer emits. Best-effort —
 * a failure here never fails the diagnosis that triggered it.
 */
export async function reconcileDataGapTasksAfterDiagnosis(workspaceId: string, businessId: string, actorId: string | null): Promise<RetireResult> {
  try {
    const { getOwnerNowView } = await import("@/services/owner-guidance/owner-now-view.service");
    const view = await getOwnerNowView(workspaceId, businessId);
    return await retireResolvedDataGapTasks(workspaceId, businessId, view.processExecution, { cashProfitEvaluated: view.cashProfitProtection !== null, triggeredByUserId: actorId });
  } catch (e) {
    console.error("[process-execution] post-diagnosis data-gap reconciliation failed", e);
    return { cancelled: 0 };
  }
}

function routeToData(r: BridgedExecutionRoute, workspaceId: string, now: Date): Record<string, unknown> {
  return {
    workspaceId, businessId: r.businessId, taskKey: r.taskKey, sourceFamily: r.sourceFamily, sourceFindingKey: r.sourceFindingKey,
    executionRoute: r.executionRoute, actionOwner: r.actionOwner, approvalLevel: r.approvalLevel,
    requiredEvidence: r.requiredEvidence,
    // Root cause (regression on completeProcessTask's evidence-count gate — see the comment there): the
    // persisted task's `evidenceRefs` column must hold ONLY genuine completion evidence -- supplied inline
    // on COMPLETE, or via an earlier SUBMIT_EVIDENCE/RECORD_PROGRESS call -- never `r.evidenceRefs`. The
    // route's `evidenceRefs` (supportingProofIds/supportingAdjudicationIds/supportingOperationalEventIds/
    // supportingEscalationIds, concatenated by the domain bridge — see process-execution-bridge.ts and
    // process-execution-bridge-expansion.ts) is supporting proof for why the underlying FINDING was raised,
    // not proof the corrective TASK was completed. Persisting it into `evidenceRefs` at create/re-sync time
    // let that unrelated context data silently satisfy (often fully, per the CREATE_CORRECTION_TASK/
    // CREATE_SOP_CHECKLIST_TASK/WORKLOAD_REDUCTION fixtures) `requiredEvidence.length` the instant a task was
    // created — before the owner ever submitted a single piece of real evidence — defeating
    // completeProcessTask's cumulative evidence-count gate and its detectFakeCompletion signal entirely.
    // Always persist [] here: a task this function creates or re-syncs is always still PROPOSED (see the
    // `existing.status !== "PROPOSED"` guard above), and no genuine-evidence action (SUBMIT_EVIDENCE,
    // RECORD_PROGRESS) can ever run against a PROPOSED task, so this never discards real evidence.
    evidenceRefs: [], completionCriteria: r.completionCriteria,
    reassessmentTrigger: r.reassessmentTrigger, riskIfIgnored: r.riskIfIgnored, ownerVisibleSummary: r.ownerVisibleSummary,
    severity: r.severity, priorityRank: r.priorityRank, updatedAt: now,
  };
}

/**
 * Source families that are genuinely workspace-level BY DESIGN (see BridgedExecutionRoute's
 * businessId doc comment and process-execution-bridge-expansion.ts, which hardcodes
 * `businessId: null` for every route these families produce). A null businessId in one of these
 * families means "workspace-level," never "not yet attributed."
 *
 * STARTUP_MODE is deliberately EXCLUDED from this set even though legacy rows exist with a null
 * businessId — createBlueprint() (startup-execution-blueprint.service.ts) always stamps
 * `session.businessId` on every task it creates, and the only STARTUP_MODE rows with a null
 * businessId are pre-D1-fix legacy rows. Their true owning business is always recoverable via
 * `linkedStartupSessionId -> OwnerStartupSession.businessId` (never ambiguous — see
 * PROCESS_EXECUTION_BUSINESS_ISOLATION docs) and treating them as workspace-level would show a
 * STARTUP_MODE task to every business in the workspace regardless of which one it actually
 * belongs to — the exact D1 launch-blocker leak. PROCESS_CORRECTION and CASH_PROFIT are also
 * excluded: they are business-scoped by design (businessId embedded directly in taskKey) and the
 * rare row with neither a businessId nor a session link is a workspace-level "insufficient data"
 * placeholder with no business signal at all — safest treated as workspace-level via the OR-null
 * fallback below, same as today, since there is nothing to attribute it to.
 */
const WORKSPACE_LEVEL_SOURCE_FAMILIES = ["WORKLOAD_REDUCTION", "CAPABILITY_GAP", "SOP_CHECKLIST", "TRAINING", "EFFECTIVENESS_RECHECK"] as const;

function bindableOf(task: TaskRow) {
  return { workspaceId: task.workspaceId, businessId: task.businessId, taskKey: task.taskKey, executionRoute: task.executionRoute, approvalLevel: task.approvalLevel, requiredEvidence: task.requiredEvidence, costEstimate: task.costEstimate ?? null };
}
function recordedBindingOf(task: TaskRow) {
  return { approvedExposureCents: task.approvedExposureCents ?? null, approvedAt: task.approvedAt ?? null, approvedByUserId: task.approvedByUserId ?? null, approvalBindingHash: task.approvalBindingHash ?? null };
}
/** True when the recorded approval still covers exactly this task and its current exposure. */
function approvalBindingCurrent(task: TaskRow): boolean { return evaluateApprovalBinding(bindableOf(task), recordedBindingOf(task)).ok; }


/**
 * Read the workspace's persisted process-execution tasks. Workspace-scoped always; ADDITIONALLY
 * business-scoped when `businessId` is supplied (D1 fix — a business-scoped cockpit read must
 * never surface a task belonging to a DIFFERENT business in the same workspace).
 *
 * `businessId` is appended as a third parameter (after `injected`) rather than inserted before it
 * so every pre-existing positional call site (`getPersistedProcessTasks(ws, deps)`, of which there
 * are many across this repo's DB test suites) keeps compiling and keeps its prior, unscoped
 * behavior unchanged — only call sites that explicitly opt in by passing a third argument get
 * business scoping.
 *
 * When a businessId IS supplied, a row is returned when EITHER:
 *   - businessId === the supplied business (the row genuinely belongs to it), OR
 *   - businessId is NULL *and* the row's sourceFamily is one of WORKSPACE_LEVEL_SOURCE_FAMILIES
 *     above — the only families that are BY DESIGN workspace-level and never carry a businessId.
 *     A null-businessId row in any OTHER family (in practice, legacy STARTUP_MODE rows) is
 *     excluded here, never treated as "workspace-level by default": null there means legacy/
 *     unattributed data, not an intentional design choice, and the launch-blocker fix is to close
 *     that gap by narrowing the fallback, not to keep guessing at read time (see the module doc
 *     comment above and the D1 controlled-beta closure PR report).
 */
export async function getPersistedProcessTasks(
  workspaceId: string,
  injected?: ProcessBridgeDeps,
  businessId?: string | null,
): Promise<TaskRow[]> {
  const deps = injected ?? (await resolveDefaultDeps());
  try {
    // isFixtureRecord: false excludes acceptance/QA fixture tasks (see
    // ACCEPTANCE_FIXTURE_ISOLATION_PLAN.md) — an ordinary owner's task list must never include a
    // task a QA blueprint run created.
    const rows = await deps.db.processExecutionTask.findMany({
      where: {
        workspaceId,
        isFixtureRecord: false,
        ...(businessId
          ? { OR: [{ businessId }, { businessId: null, sourceFamily: { in: WORKSPACE_LEVEL_SOURCE_FAMILIES } }] }
          : {}),
      },
      orderBy: { priorityRank: "asc" },
      take: 2000,
    });
    // Owner-facing view: the binding internals never leave the service. A BigInt cannot be JSON-serialised (it would fail the route),
    // and the binding hash is not a client concern; the view carries whether the approval is bound so the UI can offer re-approval.
    return rows.map((r) => {
      const { approvedExposureCents, approvalBindingHash, ...rest } = r;
      // approvalBound = the approval CURRENTLY covers this task and its exposure; a stale binding carries the reason the owner must re-approve.
      const check = r.status === "APPROVED" ? evaluateApprovalBinding(bindableOf(r as unknown as TaskRow), recordedBindingOf(r as unknown as TaskRow)) : null;
      return { ...rest, approvedExposureCents: approvedExposureCents == null ? null : approvedExposureCents.toString(), approvalBound: check ? check.ok : !!approvalBindingHash, ...(check && !check.ok ? { approvalBlockedReason: check.reason, approvalBlockedCode: check.code } : {}) } as unknown as TaskRow;
    });
  } catch (e) {
    if (e && typeof e === "object" && (e as { code?: string }).code === "P2021") return [];
    throw e;
  }
}

export interface CompleteTaskInput {
  workspaceId: string;
  businessId?: string | null;
  actorId: string | null;
  actorRole: string | null;
  taskKey: string;
  evidenceRefs: string[];
  outcomeNotes?: string | null;
}
/** Owner-visible, non-leaky failure codes for governed execution actions (PASS 25). */
/**
 * Execution-time authority revalidation for starting owner-approved work by a non-owner: reuses the delegated-authority
 * boundary check (active, non-suspended member still within money authority for the bound exposure). Returns a refusal
 * reason, or null when the starter is still authorised.
 */
async function assertStarterStillAuthorised(workspaceId: string, actorId: string | null, _route: string, exposureCents: bigint | null, client?: unknown): Promise<string | null> {
  if (!actorId) return "A signed-in member is required to start owner-approved work.";
  const [{ db: rawDb }, { assertAssigneeStillAuthorised }] = await Promise.all([import("@/lib/db"), import("@/services/execution/task-assignment.service")]);
  try {
    await assertAssigneeStillAuthorised((client ?? rawDb) as never, { workspaceId, assignedUserId: actorId, taskType: null, amountCents: exposureCents, locationId: null });
    return null;
  } catch (e) {
    // Only the delegated-authority guard's own operator-safe refusals are passed through; anything else is a generic refusal.
    if (e instanceof BadRequestError) { const reason = e.message; return reason; }
    return "You are not authorised to start this work.";
  }
}

/**
 * Approval-to-execution consumer for the approval-request ledger: when an OwnerApprovalRequest exists for this action, work may
 * start only under the LATEST request, which must be APPROVED and must cover exactly the task's current authoritative exposure
 * (an exposure changed after the decision, or a pending/deferred/rejected request, stops execution). No request = no change
 * (routine work needs none). Returns a refusal reason or null.
 */
async function approvalRequestCoversExecution(db: ProcessBridgeDb, workspaceId: string, taskKey: string, costEstimate: { toString(): string } | null | undefined, client?: unknown, taskBusinessId?: string | null): Promise<string | null> {
  const ledger = db.ownerApprovalRequest;
  if (!ledger) return null;
  const latest = await ledger.findFirst({ where: { workspaceId, actionId: taskKey }, orderBy: { createdAt: "desc" }, select: { status: true, amountCents: true, businessId: true, actionDomain: true, requestedBy: true, decidedById: true } });
  if (!latest) return null;
  // The approval is bound to ONE business: a request recorded for a different business than the task's never covers it.
  if (taskBusinessId && latest.businessId && latest.businessId !== taskBusinessId) return "The latest approval request for this action belongs to a different business; approval must be requested again.";
  if (latest.status !== "APPROVED") return `The latest approval request for this action is ${latest.status.toLowerCase()}; it must be approved before the work can start.`;
  let exposure: bigint | null;
  try { exposure = exposureCentsFromCostEstimate(costEstimate ?? null); } catch { return "The task's recorded exposure is invalid; approval must be requested again."; }
  const approved = latest.amountCents === null || latest.amountCents === undefined ? null : BigInt(latest.amountCents);
  // A null approved amount can only come from an owner decision (a delegated approver needs a declared amount equal to the exposure);
  // any recorded amount must equal the current authoritative exposure exactly.
  if (approved !== null && exposure !== approved) return "The task's financial exposure no longer matches what was approved; approval must be requested again.";
  // A delegated decision is only as good as the approver's authority NOW: revoked, expired, suspended, offboarded, reduced-ceiling or
  // out-of-line authority invalidates it (the owner's own decision never lapses this way).
  if (latest.decidedById && latest.requestedBy) {
    const { resolveApproverEligibility } = await import("@/services/owner-mode/approval-routing.service");
    const { db: rawDb } = await import("@/lib/db");
    const verdict = await resolveApproverEligibility({ workspaceId, actorId: latest.decidedById, requesterId: latest.requestedBy, actionDomain: latest.actionDomain ?? null, businessId: latest.businessId ?? null, amountCents: approved, knownExposureCents: exposure }, (client ?? rawDb) as never);
    if (!verdict.eligible) return `The authority behind this approval no longer holds: ${verdict.reason}`;
  }
  return null;
}

/**
 * Standing-instruction ceiling at execution: when this task's authority was an auto-handled standing instruction (recorded by the
 * approval resolver for this subject), it is re-evaluated against the CURRENT instruction and the task's CURRENT authoritative
 * exposure (a revoked, expired, narrowed, now-forbidden or exceeded ceiling returns the decision to the owner). Tasks with no such
 * authority record are not governed here. Skipped on narrow test doubles that expose no approval ledger.
 */
async function standingAuthorityRefusal(db: ProcessBridgeDb, workspaceId: string, taskKey: string, tx?: unknown): Promise<string | null> {
  if (!db.ownerApprovalRequest) return null;
  const { revalidateStandingAuthority } = await import("@/services/owner-mode/owner-approval-resolution.service");
  const r = await revalidateStandingAuthority({ workspaceId, subjectRef: taskKey }, undefined, tx as never);
  return r.status === "lapsed" ? `The standing instruction that authorised this work no longer covers it (${r.reason === "forbidden" ? "now forbidden" : "needs owner approval"}).` : null;
}

export type ProcessActionCode =
  | "WRONG_WORKSPACE" | "OWNER_APPROVAL_REQUIRED" | "EVIDENCE_REQUIRED" | "INVALID_TRANSITION"
  | "NEVER_AUTO" | "NOT_FOUND_OR_FORBIDDEN" | "UNAUTHORIZED" | "MISSING_INPUT"
  | "STARTUP_EXECUTION_LINKAGE_INVALID";

export type CompleteTaskResult =
  | { ok: true; taskId: string; reassessmentId: string | null }
  | { ok: false; reason: string; code: ProcessActionCode };

/**
 * Validate that a supplied businessId belongs to the workspace before it is used for a governed write
 * (reassessment linkage). Server-authoritative: a business from another workspace returns null → false.
 * Rejecting here closes the cross-workspace reassessment-linkage gap (PASS 25).
 */
async function businessInWorkspace(deps: ProcessBridgeDeps, workspaceId: string, businessId: string): Promise<boolean> {
  const found = await deps.db.ownerBusiness.findFirst({ where: { id: businessId, workspaceId }, select: { id: true } });
  return found != null;
}

/**
 * Public wrapper around the same workspace-membership check this file already uses internally for
 * governed writes (completeProcessTask / applyProcessExecutionAction). Reused by
 * POST /api/owner/process-execution's pre-materialisation guard (hostile safety correction) so a
 * businessId — whether taken from the client or recovered from a pc:/cp: taskKey via
 * parseBusinessIdFromTaskKey — is confirmed to belong to THIS workspace before it can drive
 * getOwnerNowView/persistProcessExecutionRoutes. Without this, a taskKey crafted with a genuinely
 * foreign (different-workspace, or nonexistent) business UUID would still reach materialisation and
 * could persist a dangling ProcessExecutionTask row stamped with a businessId that has no
 * corresponding OwnerBusiness in this workspace. Same fail-closed semantics as the internal check;
 * not a new trust boundary.
 */
export async function isBusinessInWorkspace(
  workspaceId: string,
  businessId: string,
  injected?: ProcessBridgeDeps,
): Promise<boolean> {
  const deps = injected ?? (await resolveDefaultDeps());
  return businessInWorkspace(deps, workspaceId, businessId);
}

/**
 * Complete a process-execution task with governed guards. Fail-closed: unknown/foreign task, non-completable
 * route, owner-approval by a non-owner, or missing/void evidence all reject. On success, opens a governed
 * reassessment for correction/SOP/training/reassessment routes and records its id.
 */
export async function completeProcessTask(
  input: CompleteTaskInput,
  injected?: ProcessBridgeDeps,
  reassessInjected?: import("@/services/owner-mode/reassessment-event.service").ReassessmentDeps,
): Promise<CompleteTaskResult> {
  const deps = injected ?? (await resolveDefaultDeps());
  // Cross-workspace linkage guard: a supplied businessId must belong to this workspace before it can be
  // written onto a reassessment (a foreign businessId is rejected, never persisted). (PASS 25)
  if (input.businessId && input.businessId.trim() && !(await businessInWorkspace(deps, input.workspaceId, input.businessId.trim()))) {
    return { ok: false, reason: "That business is not in this workspace.", code: "WRONG_WORKSPACE" };
  }
  const task = await deps.db.processExecutionTask.findFirst({ where: { workspaceId: input.workspaceId, taskKey: input.taskKey } });
  if (!task) return { ok: false, reason: "Task not found in this workspace.", code: "NOT_FOUND_OR_FORBIDDEN" };
  if (task.status === "COMPLETED") return { ok: false, reason: "Task is already completed.", code: "INVALID_TRANSITION" };
  if (isApprovalFirst(task) && task.status !== "IN_PROGRESS") {
    return { ok: false, reason: "An owner-approval task must be approved and started before it can be completed.", code: "INVALID_TRANSITION" };
  }
  // Work derived from a governed finance/budget action is completed ONLY with that action (its canonical completion carries the package
  // proofs, the delegate-reported outcome and the audit trail, and completes this task in the same transaction). A generic completion
  // here would be a second, independent execution authority that skips the canonical record.
  if (isFinancialLinkIdentity(task.sourceFamily, input.taskKey)) {
    return { ok: false, reason: "This work belongs to a finance or budget action and is completed together with that action, not on its own.", code: "INVALID_TRANSITION" };
  }
  const route = task.executionRoute as ExecutionRoute;
  if (NON_COMPLETABLE_ROUTES.has(route)) return { ok: false, reason: `A ${route} route cannot be completed — it is not an actionable task.`, code: "NEVER_AUTO" };
  if (task.approvalLevel === "OWNER_APPROVAL_REQUIRED" && input.actorRole !== "owner") {
    return { ok: false, reason: "This task requires owner approval — only the owner can complete it.", code: "OWNER_APPROVAL_REQUIRED" };
  }
  const evidenceRefs = (input.evidenceRefs ?? []).map((e) => e.trim()).filter(Boolean);
  const notesEmpty = !input.outcomeNotes || !input.outcomeNotes.trim();
  // Evidence gate + fake-completion check must both count everything the task already holds (e.g. from an
  // earlier SUBMIT_EVIDENCE / RECORD_PROGRESS call) PLUS whatever this call adds -- not just this call's own
  // evidenceRefs. Using only the fresh, per-request evidenceRefs (as before this fix) silently breaks
  // completion for any route requiring more than one distinct evidence item (e.g. CREATE_SOP_CHECKLIST_TASK,
  // which requires both "the drafted SOP/checklist change" and "evidence of adoption before it is marked
  // done" -- see evidenceForRoute in process-execution-bridge-expansion.ts): a single inline evidence entry
  // on COMPLETE was rejected even though it was valid evidence, and evidence already submitted via the
  // separate SUBMIT_EVIDENCE workflow never counted toward completion at all.
  //
  // This union is safe (does not weaken the gate to zero) ONLY because task.evidenceRefs, as persisted, is
  // guaranteed to hold nothing but genuine completion evidence: routeToData() (persistProcessExecutionRoutes,
  // above) always writes evidenceRefs: [] when a task is created or re-synced, deliberately NOT seeding it
  // from the route's own `evidenceRefs` (supportingProofIds/etc. -- proof the underlying FINDING is real,
  // not proof the corrective TASK was done). An earlier version of this fix unioned task.evidenceRefs
  // straight from the route seed and was a confirmed regression: that seed is non-empty for essentially
  // every real finding, so it alone satisfied (or nearly satisfied) requiredEvidence.length before the owner
  // ever submitted anything, letting COMPLETE succeed with zero genuine evidence. Do not reintroduce that
  // seed into evidenceRefs without also reworking this gate. Deduplicated so the same evidence string is
  // never persisted twice.
  const combinedEvidenceRefs = Array.from(new Set([...task.evidenceRefs, ...evidenceRefs]));
  if (EVIDENCE_REQUIRED_ROUTES.has(route)) {
    const minRequired = task.requiredEvidence.length > 0 ? task.requiredEvidence.length : 1;
    if (combinedEvidenceRefs.length < minRequired) {
      return { ok: false, reason: "This task requires completion evidence — it cannot be completed without it.", code: "EVIDENCE_REQUIRED" };
    }
  }
  // Fake-completion guard (verification-engine): claimed complete but no evidence and no notes (kpi unknown here).
  if (detectFakeCompletion(true, combinedEvidenceRefs.length > 0, false, notesEmpty) && EVIDENCE_REQUIRED_ROUTES.has(route)) {
    return { ok: false, reason: "Completion looks unverifiable (no evidence and no outcome note) — rejected.", code: "EVIDENCE_REQUIRED" };
  }

  const now = deps.now();
  const completed = await deps.db.$transaction(async (tx) => {
    // Status-guarded write: completion is valid only from the status it was validated against (a concurrent completion, cancellation or
    // rejection makes this match nothing instead of overwriting it).
    const written = await tx.processExecutionTask.updateMany({
      where: { workspaceId: input.workspaceId, taskKey: input.taskKey, status: task.status },
      data: {
        status: "COMPLETED", evidenceRefs: combinedEvidenceRefs,
        completedByUserId: input.actorId ?? null, completedByRole: input.actorRole ?? null, completedAt: now, updatedAt: now,
      },
    });
    if (written && typeof written.count === "number" && written.count !== 1) return false;
    await emitAuditEvent({ workspaceId: input.workspaceId, eventName: AUDIT_EVENTS.OWNER_PROCESS_EXECUTION_TASK_COMPLETED, actorId: input.actorId ?? undefined, actorType: input.actorId ? "user" : "system", entityType: "process_execution_task", entityId: task.id, payload: { taskKey: input.taskKey, executionRoute: route, evidenceCount: combinedEvidenceRefs.length, newEvidenceCount: evidenceRefs.length, completedByRole: input.actorRole ?? null }, visibility: "internal" }, tx);
    return true;
  });
  if (!completed) return { ok: false, reason: "The task changed while it was being completed; reload and retry.", code: "INVALID_TRANSITION" };

  // Completing a correction opens a governed reassessment (did the fix actually work?).
  let reassessmentId: string | null = null;
  if (REASSESSMENT_ON_COMPLETE.has(route) && input.businessId && input.businessId.trim()) {
    const { createReassessmentEvent } = await import("@/services/owner-mode/reassessment-event.service");
    const re = await createReassessmentEvent(
      {
        workspaceId: input.workspaceId, businessId: input.businessId, trigger: "execution_invalidation",
        triggerDescription: `Process-execution task ${input.taskKey} was completed — verify the correction actually resolved the ${task.sourceFindingKey} finding.`,
        actorId: input.actorId,
      },
      reassessInjected,
    );
    reassessmentId = re.id;
    await deps.db.processExecutionTask.updateMany({ where: { workspaceId: input.workspaceId, taskKey: input.taskKey }, data: { reassessmentId, updatedAt: deps.now() } });
  }
  return { ok: true, taskId: task.id, reassessmentId };
}

/**
 * Delegated-execution claim (used by process-task-delegation.service inside the DelegatedTask creation transaction):
 * flips a delegable source task to IN_PROGRESS under a status guard, mirroring the DELEGATE action. Owner-controlled,
 * non-actionable or already-moved tasks are refused with a plain reason (never silently overwritten).
 */
export async function claimProcessTaskForDelegation(
  tx: { processExecutionTask: { findFirst(a: unknown): Promise<unknown>; updateMany(a: unknown): Promise<{ count: number }> } },
  workspaceId: string,
  taskKey: string,
  now: Date,
  opts: { flip?: boolean } = {},
): Promise<{ id: string; businessId: string | null; costEstimate: { toString(): string } | null } | { error: string }> {
  const t = (await tx.processExecutionTask.findFirst({ where: { workspaceId, taskKey } })) as { id: string; businessId: string | null; status: string; executionRoute: string; approvalLevel: string; costEstimate: { toString(): string } | null } | null;
  if (!t) return { error: "Task not found in this workspace." };
  if (NON_ACTIONABLE_ROUTES.has(t.executionRoute as ExecutionRoute) || t.approvalLevel === "OWNER_APPROVAL_REQUIRED" || t.approvalLevel === "NEVER_AUTO") return { error: "An owner-controlled task cannot be delegated." };
  if (!["PROPOSED", "IN_PROGRESS"].includes(t.status)) return { error: `Cannot delegate a task that is ${t.status.toLowerCase()}.` };
  if (opts.flip === false) return { id: t.id, businessId: t.businessId, costEstimate: t.costEstimate };
  // Further work packages of an already-started task keep the original start time.
  const flipped = await tx.processExecutionTask.updateMany({ where: { workspaceId, taskKey, status: t.status }, data: t.status === "PROPOSED" ? { status: "IN_PROGRESS", actionOwner: "STAFF", workStartedAt: now, updatedAt: now } : { updatedAt: now } });
  if (flipped.count !== 1) return { error: "The task changed while it was being delegated; reload and retry." };
  return { id: t.id, businessId: t.businessId, costEstimate: t.costEstimate };
}

// ── Interactive execution affordances (PASS 22) ────────────────────────────────────────────────────────

export type ProcessExecutionAction =
  | "START" | "APPROVE" | "REJECT" | "DELEGATE" | "SUBMIT_EVIDENCE" | "COMPLETE"
  | "REQUEST_REASSESSMENT" | "MARK_BLOCKED" | "REQUEST_MISSING_DATA"
  // Phase 3
  | "ACKNOWLEDGE" | "RECORD_PROGRESS" | "RECORD_OUTCOME" | "VERIFY_OUTCOME";

/** Terminal statuses — no further transition is allowed (except via early-exit paths). */
const TERMINAL_STATUSES: ReadonlySet<string> = new Set(["REJECTED", "OUTCOME_VERIFIED", "CANCELLED"]);
/** Routes that can never be started/approved/completed/delegated (they are display/blocked, not tasks). */
const NON_ACTIONABLE_ROUTES: ReadonlySet<ExecutionRoute> = new Set(["MONITOR_ONLY", "BLOCK_UNSAFE_ACTION"]);

export interface ProcessActionInput {
  workspaceId: string;
  businessId?: string | null;
  actorId: string | null;
  actorRole: string | null;
  taskKey: string;
  action: ProcessExecutionAction;
  evidenceRefs?: string[];
  reason?: string | null;
  delegateToRole?: "MANAGER" | "STAFF" | null;
  outcomeNotes?: string | null;
  // Phase 3 fields
  progressPct?: number | null;
  stage?: string | null;
  outcomeStatus?: string | null;
  /** Measured result of the task's target metric (the baseline and metric name come from the task's plan). */
  measuredValue?: number | null;
  measurementPeriodStart?: Date | null;
  measurementPeriodEnd?: Date | null;
  externalEventFlag?: boolean;
}
export type ProcessActionResult =
  | { ok: true; taskId: string; status: string; reassessmentId?: string | null; outcomeId?: string | null; progressRecordId?: string | null; verificationClassification?: string | null; participantsKnown?: boolean; basis?: "MEASURED" | "REPORTED"; selfVerified?: boolean }
  | { ok: false; reason: string; code: ProcessActionCode };

/** Owner-approval work is approval-first: it may only start, progress, pause or complete after the owner approved it. */
function isApprovalFirst(task: TaskRow): boolean {
  return task.approvalLevel === "OWNER_APPROVAL_REQUIRED";
}

/** True when this task's material decision is owner-only (owner-approval or an unsafe/never-auto action). */
function isOwnerOnly(task: TaskRow): boolean {
  return task.approvalLevel === "OWNER_APPROVAL_REQUIRED" || task.approvalLevel === "NEVER_AUTO";
}

/**
 * Apply a governed interactive action to a ProcessExecutionTask (PASS 22). Fail-closed on every guardrail:
 * unknown/foreign task, terminal task, impossible transition, owner-only action by a non-owner, unsafe delegate,
 * or evidence-less completion. Every transition writes an audit event in the same transaction. COMPLETE reuses
 * the evidence-gated completeProcessTask (which also opens the reassessment). No external side effect ever.
 */
export async function applyProcessExecutionAction(
  input: ProcessActionInput,
  injected?: ProcessBridgeDeps,
  reassessInjected?: import("@/services/owner-mode/reassessment-event.service").ReassessmentDeps,
): Promise<ProcessActionResult> {
  const deps = injected ?? (await resolveDefaultDeps());
  // Cross-workspace linkage guard: any supplied businessId must belong to this workspace before it is used
  // for a governed write (reassessment). A foreign businessId fails closed and is never persisted. (PASS 25)
  if (input.businessId && input.businessId.trim() && !(await businessInWorkspace(deps, input.workspaceId, input.businessId.trim()))) {
    return { ok: false, reason: "That business is not in this workspace.", code: "WRONG_WORKSPACE" };
  }
  const task = await deps.db.processExecutionTask.findFirst({ where: { workspaceId: input.workspaceId, taskKey: input.taskKey } });
  if (!task) return { ok: false, reason: "Task not found in this workspace.", code: "NOT_FOUND_OR_FORBIDDEN" };
  // Defense-in-depth business isolation: taskKey already embeds businessId for PROCESS_CORRECTION/
  // CASH_PROFIT routes (see process-execution-bridge.ts), so a caller cannot normally reach another
  // business's task through a bare taskKey collision -- but a caller could still supply a taskKey it
  // read from Business A's view alongside a businessId claiming Business B. Refuse identically to
  // "not found" (never reveal that the task belongs to a different business).
  if (task.businessId && input.businessId && input.businessId.trim() && task.businessId !== input.businessId.trim()) {
    return { ok: false, reason: "Task not found in this workspace.", code: "NOT_FOUND_OR_FORBIDDEN" };
  }
  const route = task.executionRoute as ExecutionRoute;

  // ── Phase 3: ACKNOWLEDGE ──────────────────────────────────────────────────
  if (input.action === "ACKNOWLEDGE") {
    // Idempotent: if already ACKNOWLEDGED or further along, succeed without mutation
    const PAST_ACKNOWLEDGE: ReadonlySet<string> = new Set(["ACKNOWLEDGED", "IN_PROGRESS", "BLOCKED", "NEEDS_DATA", "COMPLETED", "OUTCOME_RECORDED", "OUTCOME_DISPUTED", "OUTCOME_VERIFIED", "APPROVED", "DELEGATED"]);
    if (PAST_ACKNOWLEDGE.has(task.status)) {
      return { ok: true, taskId: task.id, status: task.status };
    }
    if (task.status !== "PROPOSED") {
      return { ok: false, reason: `Cannot acknowledge a task with status ${task.status}.`, code: "INVALID_TRANSITION" };
    }
    const now = deps.now();
    await deps.db.$transaction(async (tx) => {
      await tx.processExecutionTask.updateMany({
        where: { workspaceId: input.workspaceId, taskKey: input.taskKey, status: "PROPOSED" },
        data: { status: "ACKNOWLEDGED", acknowledgedAt: now, acknowledgedByUserId: input.actorId ?? null, updatedAt: now },
      });
      await emitAuditEvent({ workspaceId: input.workspaceId, eventName: AUDIT_EVENTS.OWNER_PROCESS_EXECUTION_TASK_ACKNOWLEDGED, actorId: input.actorId ?? undefined, actorType: input.actorId ? "user" : "system", entityType: "process_execution_task", entityId: task.id, payload: { taskKey: input.taskKey, fromStatus: "PROPOSED", toStatus: "ACKNOWLEDGED" }, visibility: "internal" }, tx);
    });
    return { ok: true, taskId: task.id, status: "ACKNOWLEDGED" };
  }

  // ── Phase 3: RECORD_PROGRESS ─────────────────────────────────────────────
  if (input.action === "RECORD_PROGRESS") {
    const NON_PROGRESS_STATUSES: ReadonlySet<string> = new Set(["PROPOSED", "REJECTED", "OUTCOME_VERIFIED", "CANCELLED"]);
    if (NON_PROGRESS_STATUSES.has(task.status) || (isApprovalFirst(task) && task.status !== "IN_PROGRESS")) {
      return { ok: false, reason: `Cannot record progress on a task with status ${task.status}.`, code: "INVALID_TRANSITION" };
    }
    const refs = (input.evidenceRefs ?? []).map((e) => e.trim()).filter(Boolean);
    const now = deps.now();
    let progressRecordId = "";
    await deps.db.$transaction(async (tx) => {
      const prog = await tx.processExecutionTaskProgress.create({
        data: {
          workspaceId: input.workspaceId,
          taskId: task.id,
          actorId: input.actorId ?? "system",
          progressPct: input.progressPct ?? null,
          stage: input.stage ?? null,
          note: input.reason ?? null,
          blockerActive: false,
          createdAt: now,
        },
      });
      progressRecordId = prog.id;
      // Merge any new evidence refs into task
      if (refs.length > 0) {
        await tx.processExecutionTask.updateMany({
          where: { workspaceId: input.workspaceId, taskKey: input.taskKey },
          data: { evidenceRefs: [...task.evidenceRefs, ...refs], updatedAt: now },
        });
      }
      await emitAuditEvent({ workspaceId: input.workspaceId, eventName: AUDIT_EVENTS.OWNER_PROCESS_EXECUTION_TASK_PROGRESS_RECORDED, actorId: input.actorId ?? undefined, actorType: input.actorId ? "user" : "system", entityType: "process_execution_task", entityId: task.id, payload: { taskKey: input.taskKey, progressPct: input.progressPct ?? null, stage: input.stage ?? null, progressRecordId }, visibility: "internal" }, tx);
    });
    return { ok: true, taskId: task.id, status: task.status, progressRecordId };
  }

  // ── Phase 3: RECORD_OUTCOME ──────────────────────────────────────────────
  if (input.action === "RECORD_OUTCOME" || input.action === "VERIFY_OUTCOME") {
    // A financial action's outcome is measured, attributed and learned from once, on the action itself (its own verification record).
    if (isFinancialLinkIdentity(task.sourceFamily, input.taskKey)) return { ok: false, reason: "The outcome of finance/budget work is recorded and verified on the finance or budget action itself.", code: "INVALID_TRANSITION" };
  }
  if (input.action === "RECORD_OUTCOME") {
    if (task.status !== "COMPLETED") {
      return { ok: false, reason: "RECORD_OUTCOME requires task status COMPLETED.", code: "INVALID_TRANSITION" };
    }
    // Idempotent: if outcome already recorded, return the existing outcomeId
    if (task.outcomeId) {
      return { ok: true, taskId: task.id, status: task.status, outcomeId: task.outcomeId };
    }
    if (!input.businessId || !input.businessId.trim()) {
      return { ok: false, reason: "businessId is required to record an outcome.", code: "MISSING_INPUT" };
    }
    if (!(await businessInWorkspace(deps, input.workspaceId, input.businessId.trim()))) {
      return { ok: false, reason: "That business is not in this workspace.", code: "WRONG_WORKSPACE" };
    }
    if (!input.outcomeStatus) {
      return { ok: false, reason: "outcomeStatus is required for RECORD_OUTCOME — specify the actual outcome (e.g. 'worked', 'partially_worked', 'did_not_work').", code: "MISSING_INPUT" };
    }
    const { recordOwnerActionOutcome } = await import("@/services/owner-mode/owner-action-outcome.service");
    const outcomeStatusInput = input.outcomeStatus as import("@/services/owner-mode/owner-action-outcome.service").OutcomeStatus;
    const outcome = await recordOwnerActionOutcome(input.workspaceId, input.actorId ?? "system", {
      businessId: input.businessId.trim(),
      outcomeStatus: outcomeStatusInput,
      ownerReportedResult: input.outcomeNotes ?? undefined,
      evidenceQuality: (input.evidenceRefs ?? []).length > 0 ? "moderate" : "weak",
      // Numeric grounding: a measured value is judged against the baseline/metric persisted on the task's own plan.
      ...(input.measuredValue != null && task.baselineValue != null && task.targetMetricName
        ? { actualMetricName: task.targetMetricName, beforeValue: task.baselineValue, afterValue: input.measuredValue,
            ...(input.measurementPeriodStart ? { measurementPeriodStart: input.measurementPeriodStart } : {}),
            ...(input.measurementPeriodEnd ? { measurementPeriodEnd: input.measurementPeriodEnd } : {}) }
        : {}),
      ...(input.externalEventFlag ? { externalEventFlag: true } : {}),
      taskKey: input.taskKey,
      taskType: "process_execution",
    });
    const now = deps.now();
    await deps.db.$transaction(async (tx) => {
      await tx.processExecutionTask.updateMany({
        where: { workspaceId: input.workspaceId, taskKey: input.taskKey, outcomeId: null },
        data: { status: "OUTCOME_RECORDED", outcomeId: outcome.id, outcomeRecordedAt: now, updatedAt: now },
      });
      await emitAuditEvent({ workspaceId: input.workspaceId, eventName: AUDIT_EVENTS.OWNER_PROCESS_EXECUTION_OUTCOME_RECORDED, actorId: input.actorId ?? undefined, actorType: input.actorId ? "user" : "system", entityType: "process_execution_task", entityId: task.id, payload: { taskKey: input.taskKey, outcomeId: outcome.id, outcomeStatus: outcomeStatusInput, businessId: (input.businessId ?? "").trim() }, visibility: "internal" }, tx);
    });
    return { ok: true, taskId: task.id, status: "OUTCOME_RECORDED", outcomeId: outcome.id };
  }

  // ── Phase 3: VERIFY_OUTCOME ──────────────────────────────────────────────
  if (input.action === "VERIFY_OUTCOME") {
    if (!["OUTCOME_RECORDED", "OUTCOME_DISPUTED"].includes(task.status)) {
      return { ok: false, reason: "VERIFY_OUTCOME requires task status OUTCOME_RECORDED or OUTCOME_DISPUTED.", code: "INVALID_TRANSITION" };
    }
    if (!task.outcomeId) {
      return { ok: false, reason: "No outcome has been recorded for this task. Use RECORD_OUTCOME first.", code: "MISSING_INPUT" };
    }
    const { verifyOwnerActionOutcome, triggerPostVerificationSideEffects } = await import("@/services/owner-mode/owner-outcome-verification.service");
    // Funnel milestone (non-throwing, enum/id only): the owner has asked for this outcome to be verified.
    await recordProductEvent({ name: "outcome_verification_started", workspaceId: input.workspaceId, actorId: input.actorId ?? undefined });
    let verificationClassification: string;
    let selfVerified = false;
    let participantsKnown = true;
    let basis: "MEASURED" | "REPORTED" = "REPORTED";
    try {
      const result = await verifyOwnerActionOutcome(input.workspaceId, task.outcomeId, input.actorId ?? "system", input.reason ?? null);
      verificationClassification = result.verificationClassification;
      selfVerified = result.selfVerified ?? false;
      participantsKnown = result.participantsKnown ?? true;
      basis = result.basis ?? "REPORTED";
    } catch (err: unknown) {
      if (err && typeof err === "object" && "statusCode" in err) {
        const e = err as { statusCode: number; message: string; code: string };
        if (e.statusCode === 404) {
          return { ok: false, reason: e.message, code: "NOT_FOUND_OR_FORBIDDEN" };
        }
        if (e.statusCode === 409 && e.code === "OUTCOME_ALREADY_VERIFIED") {
          return { ok: false, reason: e.message, code: "INVALID_TRANSITION" };
        }
        if (e.statusCode === 403) {
          return { ok: false, reason: e.message, code: "UNAUTHORIZED" };
        }
        if (e.statusCode === 409 && e.code === "OBSERVATION_WINDOW_OPEN") {
          return { ok: false, reason: e.message, code: "INVALID_TRANSITION" };
        }
        if (e.statusCode === 409 && e.code === "INSUFFICIENT_EVIDENCE") {
          return { ok: false, reason: e.message, code: "INVALID_TRANSITION" };
        }
      }
      throw err;
    }
    const now = deps.now();
    await deps.db.$transaction(async (tx) => {
      await tx.processExecutionTask.updateMany({
        where: { workspaceId: input.workspaceId, taskKey: input.taskKey },
        data: { status: "OUTCOME_VERIFIED", updatedAt: now },
      });
      await emitAuditEvent({ workspaceId: input.workspaceId, eventName: AUDIT_EVENTS.OWNER_PROCESS_EXECUTION_OUTCOME_VERIFIED, actorId: input.actorId ?? undefined, actorType: input.actorId ? "user" : "system", entityType: "process_execution_task", entityId: task.id, payload: { taskKey: input.taskKey, outcomeId: task.outcomeId, verificationClassification, selfVerified }, visibility: "internal" }, tx);
    });
    await recordProductEvent({
      name: "outcome_verified", workspaceId: input.workspaceId, actorId: input.actorId ?? undefined,
      props: { verificationClass: String(verificationClassification).toUpperCase().replace(/[^A-Z0-9_]/g, "_").slice(0, 40) },
    });
    // Best-effort post-verification side effects (reassessment + learning)
    const businessId = input.businessId?.trim() ?? task.sourceFindingKey;
    setImmediate(() => {
      triggerPostVerificationSideEffects(
        input.workspaceId, businessId, task.outcomeId!, input.taskKey,
        verificationClassification as import("@/services/owner-mode/owner-outcome-verification.service").OwnerOutcomeVerificationClass,
        input.actorId ?? "system"
      ).catch((err) => console.error("[phase3] post-verification side effects failed", err));
    });
    return { ok: true, taskId: task.id, status: "OUTCOME_VERIFIED", verificationClassification, selfVerified, participantsKnown, basis };
  }

  // COMPLETE reuses the evidence-gated completion path (owner-only + fake-completion guard + reassessment).
  if (input.action === "COMPLETE") {
    const r = await completeProcessTask(
      { workspaceId: input.workspaceId, businessId: input.businessId, actorId: input.actorId, actorRole: input.actorRole, taskKey: input.taskKey, evidenceRefs: input.evidenceRefs ?? [], outcomeNotes: input.outcomeNotes },
      deps, reassessInjected,
    );
    return r.ok ? { ok: true, taskId: r.taskId, status: "COMPLETED", reassessmentId: r.reassessmentId } : r;
  }

  // REQUEST_REASSESSMENT is allowed even on a completed task (re-open the question), and needs a businessId.
  if (input.action === "REQUEST_REASSESSMENT") {
    if (!input.businessId || !input.businessId.trim()) return { ok: false, reason: "businessId is required to open a reassessment.", code: "MISSING_INPUT" };
    const { createReassessmentEvent } = await import("@/services/owner-mode/reassessment-event.service");
    const re = await createReassessmentEvent(
      { workspaceId: input.workspaceId, businessId: input.businessId, trigger: "owner_dispute", triggerDescription: `Owner requested a reassessment of process-execution task ${input.taskKey} (${task.sourceFindingKey}).`, actorId: input.actorId },
      reassessInjected,
    );
    await deps.db.processExecutionTask.updateMany({ where: { workspaceId: input.workspaceId, taskKey: input.taskKey }, data: { reassessmentId: re.id, updatedAt: deps.now() } });
    return { ok: true, taskId: task.id, status: task.status, reassessmentId: re.id };
  }

  if (TERMINAL_STATUSES.has(task.status)) return { ok: false, reason: `Task is ${task.status.toLowerCase()} — no further action is allowed.`, code: "INVALID_TRANSITION" };
  if (NON_ACTIONABLE_ROUTES.has(route)) return { ok: false, reason: `A ${route} route has no interactive action — it is monitor-only or blocked.`, code: "NEVER_AUTO" };

  let nextStatus = task.status;
  const data: Record<string, unknown> = {};

  // Fingerprint fields captured from the outer auth check for in-transaction re-verification.
  // The outer check (G2-1..G2-20) provides the primary authorization gate. The fingerprint
  // guard inside the mutation transaction closes the specific race where the GO decision is
  // superseded or its approval package hash changes between the outer check and the DB write.
  let startupFingerprintDecisionId: string | null = null;
  let startupFingerprintHash: string | null = null;
  let startupFingerprintSessionId: string | null = null;
  let startupFingerprintAction: string | null = null;

  if (input.action === "START" || input.action === "DELEGATE" || input.action === "APPROVE") {
    // Work derived from a governed finance/budget action proceeds only while that action is open and its exposure still equals the commitment.
    const link = await financialLinkRefusal(deps.db as never, { workspaceId: input.workspaceId, sourceFamily: task.sourceFamily, sourceFindingKey: task.sourceFindingKey, businessId: task.businessId, costEstimate: task.costEstimate ?? null });
    if (link) return { ok: false, reason: link.message, code: "UNAUTHORIZED" };
  }
  if (input.action === "START" || input.action === "DELEGATE") {
    const refusal = (await approvalRequestCoversExecution(deps.db, input.workspaceId, input.taskKey, task.costEstimate, undefined, task.businessId)) ?? (await standingAuthorityRefusal(deps.db, input.workspaceId, input.taskKey));
    if (refusal) return { ok: false, reason: refusal, code: "OWNER_APPROVAL_REQUIRED" };
  }

  switch (input.action) {
    case "START": {
      // Owner-approval work is approved BEFORE it starts (PROPOSED → APPROVED → IN_PROGRESS); START
      // from any pre-approval status would let work begin without the owner's approval.
      if (task.approvalLevel === "OWNER_APPROVAL_REQUIRED") {
        if (task.status !== "APPROVED") {
          // Pre-start states genuinely need (re-)approval; any other status (in progress, completed, rejected,
          // outcome states, cancelled) is simply not a startable transition.
          if (["PROPOSED", "ACKNOWLEDGED", "BLOCKED", "NEEDS_DATA"].includes(task.status)) return { ok: false, reason: "This task requires owner approval before it can be started.", code: "OWNER_APPROVAL_REQUIRED" };
          return { ok: false, reason: `Cannot start a task that is ${task.status.toLowerCase()}.`, code: "INVALID_TRANSITION" };
        }
        // Execution-time revalidation: the approval must still cover exactly this task and its recorded exposure.
        const binding = evaluateApprovalBinding(
          { workspaceId: task.workspaceId, businessId: task.businessId, taskKey: task.taskKey, executionRoute: task.executionRoute, approvalLevel: task.approvalLevel, requiredEvidence: task.requiredEvidence, costEstimate: task.costEstimate ?? null },
          { approvedExposureCents: task.approvedExposureCents ?? null, approvedAt: task.approvedAt ?? null, approvedByUserId: task.approvedByUserId ?? null, approvalBindingHash: task.approvalBindingHash ?? null },
        );
        if (!binding.ok) return { ok: false, reason: binding.reason, code: "OWNER_APPROVAL_REQUIRED" };
        // ... and the person starting it must still hold current authority for that exposure (the owner is unrestricted).
        if (input.actorRole !== "owner") {
          const authz = await assertStarterStillAuthorised(input.workspaceId, input.actorId, task.executionRoute, binding.exposureCents);
          if (authz) return { ok: false, reason: authz, code: "UNAUTHORIZED" };
        }
      } else {
        if (!["PROPOSED", "ACKNOWLEDGED", "NEEDS_DATA", "BLOCKED"].includes(task.status)) return { ok: false, reason: `Cannot start a task that is ${task.status.toLowerCase()}.`, code: "INVALID_TRANSITION" };
        // No approval request is not a free pass: an owner-reserved (never-auto) task is the owner's to start, and a non-owner may start
        // work that carries money only within their current delegated money authority.
        if (task.approvalLevel === "NEVER_AUTO" && input.actorRole !== "owner") return { ok: false, reason: "This action cannot be automated — only the owner can start it.", code: "OWNER_APPROVAL_REQUIRED" };
        if (input.actorRole !== "owner") {
          let exposure: bigint | null;
          try { exposure = exposureCentsFromCostEstimate(task.costEstimate ?? null); } catch { return { ok: false, reason: "The task's recorded exposure is invalid; the owner must review it.", code: "UNAUTHORIZED" }; }
          if (exposure !== null && exposure > BigInt(0)) {
            const authz = await assertStarterStillAuthorised(input.workspaceId, input.actorId, task.executionRoute, exposure);
            if (authz) return { ok: false, reason: authz, code: "UNAUTHORIZED" };
          }
        }
      }
      // G3: Startup execution gate — every STARTUP_MODE task must have all three link fields populated.
      // Missing links fail CLOSED — they indicate a misconfigured or bypassed blueprint creation.
      if (task.sourceFamily === "STARTUP_MODE") {
        if (!task.linkedStartupSessionId || !task.linkedStartupBlueprintId || !task.linkedStartupPlanId) {
          return { ok: false, reason: "Startup task is missing required session, blueprint, or plan link — execution blocked.", code: "STARTUP_EXECUTION_LINKAGE_INVALID" };
        }
        const { assertStartupExecutionAuthorization, emitStartupAuthorizationDenied } = await import("@/services/owner-strategy/startup-session.service");
        const planLookup = await (async () => {
          const { db: rawDb } = await import("@/lib/db");
          return rawDb.startupExecutionPlan.findFirst({
            where: { id: task.linkedStartupPlanId!, workspaceId: input.workspaceId },
            select: { ownerDecisionId: true, ideaId: true },
          });
        })();
        if (!planLookup?.ownerDecisionId) {
          return { ok: false, reason: "Startup execution plan not found — cannot authorize task start.", code: "NOT_FOUND_OR_FORBIDDEN" };
        }
        const authResult = await assertStartupExecutionAuthorization(input.workspaceId, {
          sessionId: task.linkedStartupSessionId,
          blueprintId: task.linkedStartupBlueprintId,
          planId: task.linkedStartupPlanId,
          ownerDecisionId: planLookup.ownerDecisionId,
          ideaId: planLookup.ideaId,
          actionType: "START_TASK",
        });
        if (!authResult.authorized) {
          await emitStartupAuthorizationDenied(input.workspaceId, task.linkedStartupSessionId, input.actorId ?? null, "START_TASK", authResult.violations);
          return { ok: false, reason: `Startup execution gate: ${authResult.violations.join("; ")}`, code: "UNAUTHORIZED" };
        }
        // Capture fingerprint for in-transaction re-verification (closes the concurrency race).
        startupFingerprintDecisionId = planLookup.ownerDecisionId;
        startupFingerprintHash = authResult.approvalPackageHash;
        startupFingerprintSessionId = task.linkedStartupSessionId;
        startupFingerprintAction = "START_TASK";
      }
      nextStatus = "IN_PROGRESS";
      if (!task.workStartedAt) data.workStartedAt = deps.now();
      break;
    }
    case "APPROVE":
      if (task.approvalLevel !== "OWNER_APPROVAL_REQUIRED") return { ok: false, reason: "Only an owner-approval task can be approved.", code: "INVALID_TRANSITION" };
      if (input.actorRole !== "owner") return { ok: false, reason: "This action cannot be automated — only the owner can approve it.", code: "OWNER_APPROVAL_REQUIRED" };
      // Compatibility path: an APPROVED task whose approval predates exposure binding (no binding hash) is re-approved explicitly by the owner,
      // who then sees and binds the exposure as it stands now. Nothing is granted retrospectively; an approval whose binding is still current is not re-approvable; one whose exposure or task changed since approval (EXPOSURE_CHANGED / BROKEN) is re-approved the same way.
      if (!["PROPOSED", "ACKNOWLEDGED", "BLOCKED", "NEEDS_DATA"].includes(task.status) && !(task.status === "APPROVED" && !approvalBindingCurrent(task))) return { ok: false, reason: `Cannot approve a task that is ${task.status.toLowerCase()}.`, code: "INVALID_TRANSITION" };
      {
        let exposure: bigint | null;
        try { exposure = exposureCentsFromCostEstimate(task.costEstimate ?? null); } catch {
          return { ok: false, reason: "The task's recorded financial exposure is invalid and cannot be approved; correct it first.", code: "INVALID_TRANSITION" };
        }
        data.approvedExposureCents = exposure;
        data.approvedAt = deps.now();
        data.approvedByUserId = input.actorId ?? null;
        data.approvalBindingHash = approvalBindingHash(
          { workspaceId: task.workspaceId, businessId: task.businessId, taskKey: task.taskKey, executionRoute: task.executionRoute, approvalLevel: task.approvalLevel, requiredEvidence: task.requiredEvidence, costEstimate: task.costEstimate ?? null },
          exposure,
        );
      }
      nextStatus = "APPROVED"; break;
    case "REJECT":
      if (isOwnerOnly(task) && input.actorRole !== "owner") return { ok: false, reason: "Only the owner can reject this owner-controlled task.", code: "OWNER_APPROVAL_REQUIRED" };
      if (!input.reason || !input.reason.trim()) return { ok: false, reason: "A reason is required to reject a task.", code: "MISSING_INPUT" };
      nextStatus = "REJECTED"; data.notes = input.reason.trim(); break;
    case "DELEGATE": {
      if (isOwnerOnly(task)) return { ok: false, reason: "An owner-controlled (owner-approval / never-auto) task cannot be delegated.", code: "OWNER_APPROVAL_REQUIRED" };
      if (input.delegateToRole !== "MANAGER" && input.delegateToRole !== "STAFF") return { ok: false, reason: "Delegate target must be MANAGER or STAFF.", code: "MISSING_INPUT" };
      if (!["PROPOSED", "IN_PROGRESS"].includes(task.status)) return { ok: false, reason: `Cannot delegate a task that is ${task.status.toLowerCase()}.`, code: "INVALID_TRANSITION" };
      // Startup execution gate at DELEGATE boundary — same linkage and authorization check as START
      if (task.sourceFamily === "STARTUP_MODE") {
        if (!task.linkedStartupSessionId || !task.linkedStartupBlueprintId || !task.linkedStartupPlanId) {
          return { ok: false, reason: "Startup task is missing required session, blueprint, or plan link — delegation blocked.", code: "STARTUP_EXECUTION_LINKAGE_INVALID" };
        }
        const { assertStartupExecutionAuthorization, emitStartupAuthorizationDenied } = await import("@/services/owner-strategy/startup-session.service");
        const { db: rawDb } = await import("@/lib/db");
        const planLookup = await rawDb.startupExecutionPlan.findFirst({
          where: { id: task.linkedStartupPlanId!, workspaceId: input.workspaceId },
          select: { ownerDecisionId: true, ideaId: true },
        });
        if (!planLookup?.ownerDecisionId) {
          return { ok: false, reason: "Startup execution plan not found — cannot authorize delegation.", code: "NOT_FOUND_OR_FORBIDDEN" };
        }
        const authResult = await assertStartupExecutionAuthorization(input.workspaceId, {
          sessionId: task.linkedStartupSessionId,
          blueprintId: task.linkedStartupBlueprintId,
          planId: task.linkedStartupPlanId,
          ownerDecisionId: planLookup.ownerDecisionId,
          ideaId: planLookup.ideaId,
          actionType: "DELEGATE_TASK",
        });
        if (!authResult.authorized) {
          await emitStartupAuthorizationDenied(input.workspaceId, task.linkedStartupSessionId, input.actorId ?? null, "DELEGATE_TASK", authResult.violations);
          return { ok: false, reason: `Startup execution gate: ${authResult.violations.join("; ")}`, code: "UNAUTHORIZED" };
        }
        // Capture fingerprint for in-transaction re-verification (closes the concurrency race).
        startupFingerprintDecisionId = planLookup.ownerDecisionId;
        startupFingerprintHash = authResult.approvalPackageHash;
        startupFingerprintSessionId = task.linkedStartupSessionId;
        startupFingerprintAction = "DELEGATE_TASK";
      }
      nextStatus = "IN_PROGRESS"; data.actionOwner = input.delegateToRole; break;
    }
    case "SUBMIT_EVIDENCE": {
      const refs = (input.evidenceRefs ?? []).map((e) => e.trim()).filter(Boolean);
      if (refs.length === 0) return { ok: false, reason: "No evidence supplied.", code: "EVIDENCE_REQUIRED" };
      data.evidenceRefs = [...task.evidenceRefs, ...refs];
      // Evidence never starts owner-approval work; it only appends. Other tasks keep PROPOSED → IN_PROGRESS.
      if (task.status === "PROPOSED" && !isApprovalFirst(task)) nextStatus = "IN_PROGRESS";
      break;
    }
    case "MARK_BLOCKED":
      if (isApprovalFirst(task) && task.status !== "IN_PROGRESS") return { ok: false, reason: "An owner-approval task can only be paused once work is in progress.", code: "INVALID_TRANSITION" };
      if (!input.reason || !input.reason.trim()) return { ok: false, reason: "A reason is required to block a task.", code: "MISSING_INPUT" };
      nextStatus = "BLOCKED"; data.notes = input.reason.trim(); break;
    case "REQUEST_MISSING_DATA":
      if (isApprovalFirst(task) && task.status !== "IN_PROGRESS") return { ok: false, reason: "An owner-approval task can only be paused once work is in progress.", code: "INVALID_TRANSITION" };
      nextStatus = "NEEDS_DATA"; break;
  }

  const now = deps.now();
  data.status = nextStatus;
  data.updatedAt = now;

  // In-transaction fingerprint guard: re-checks the GO decision inside the same transaction
  // as the task write. If the decision was superseded or its hash changed between the outer
  // auth check and this transaction, the transaction returns a denial result (no mutations
  // committed). Using a typed return value avoids outer-let mutation that TypeScript's CFA
  // cannot track through async callbacks.
  type TxResult =
    | { denied: true; violations: string[]; sessionId: string; actionType: string }
    | { denied: false }
    | { denied: true; conflict: true; violations: string[]; sessionId: string; actionType: string };

  const txResult = await deps.db.$transaction(async (tx) => {
    // Authority/exposure race closure (START/DELEGATE): share-lock the workspace's memberships (a concurrent revoke/suspend/ceiling change
    // waits for this transaction to commit, so what is checked below cannot change before the write) and re-check approval coverage and
    // starter authority against committed state. Skipped on test doubles that expose no raw-SQL client.
    const rawTx = tx as unknown as { $queryRaw?: (q: unknown, ...v: unknown[]) => Promise<unknown> };
    // Financial authority is re-read INSIDE this transaction under the source/approval row locks (the pre-check above only gives a fast refusal).
    if (input.action === "START" || input.action === "DELEGATE" || input.action === "APPROVE") {
      const inTx = await financialLinkRefusal(tx as never, { workspaceId: input.workspaceId, sourceFamily: task.sourceFamily, sourceFindingKey: task.sourceFindingKey, businessId: task.businessId, costEstimate: task.costEstimate ?? null }, { inTransaction: true });
      if (inTx) return { denied: true as const, conflict: true as const, violations: [inTx.message], sessionId: "", actionType: input.action } satisfies TxResult;
    }
    if ((input.action === "START" || input.action === "DELEGATE") && typeof rawTx.$queryRaw === "function") {
      const { Prisma } = await import("@/generated/prisma/client");
      await rawTx.$queryRaw(Prisma.sql`SELECT id FROM workspace_memberships WHERE workspace_id = ${input.workspaceId}::uuid FOR SHARE`);
      const again = (await approvalRequestCoversExecution(tx as unknown as ProcessBridgeDb, input.workspaceId, input.taskKey, task.costEstimate, tx, task.businessId)) ?? (await standingAuthorityRefusal({ ownerApprovalRequest: {} } as unknown as ProcessBridgeDb, input.workspaceId, input.taskKey, tx));
      if (again) return { denied: true as const, conflict: true as const, violations: [again], sessionId: "", actionType: input.action } satisfies TxResult;
      if (input.action === "START" && input.actorRole !== "owner") {
        let exp: bigint | null = null;
        try { exp = exposureCentsFromCostEstimate(task.costEstimate ?? null); } catch { exp = null; }
        if (exp !== null && exp > BigInt(0)) {
          const authz = await assertStarterStillAuthorised(input.workspaceId, input.actorId, task.executionRoute, exp, tx);
          if (authz) return { denied: true as const, conflict: true as const, violations: [authz], sessionId: "", actionType: input.action } satisfies TxResult;
        }
      }
    }
    if (startupFingerprintDecisionId !== null && startupFingerprintSessionId !== null) {
      // Pattern A: UPDATE (not SELECT) acquires exclusive row lock on the GO decision inside
      // the task-mutation transaction. A concurrent supersession or hash change between the
      // outer auth check and this transaction would cause count=0 → deny. A read-only findFirst
      // cannot close this race; the UPDATE makes the check-and-lock atomic.
      const decisionGuard = await tx.startupOwnerDecision.updateMany({
        where: {
          id: startupFingerprintDecisionId,
          workspaceId: input.workspaceId,
          supersededById: null,
          ...(startupFingerprintHash !== null ? { packageHashSha256: startupFingerprintHash } : {}),
        },
        data: { workspaceId: input.workspaceId }, // no-op: acquires exclusive row lock
      });
      if (decisionGuard.count === 0) {
        return {
          denied: true as const,
          violations: ["Startup authorization invalidated: GO decision was superseded or approval package changed concurrently — retry after reapproval"],
          sessionId: startupFingerprintSessionId,
          actionType: startupFingerprintAction ?? "UNKNOWN",
        } satisfies TxResult;
      }
    }
    // Status-guarded write: the transition is valid only from the status it was validated against.
    const written = await tx.processExecutionTask.updateMany({ where: { workspaceId: input.workspaceId, taskKey: input.taskKey, status: task.status, ...(task.updatedAt instanceof Date ? { updatedAt: task.updatedAt } : {}) }, data });
    if (written.count !== 1) return { denied: true as const, conflict: true as const, violations: ["The task changed while this action was being applied; reload and retry."], sessionId: "", actionType: input.action } satisfies TxResult;
    await emitAuditEvent({ workspaceId: input.workspaceId, eventName: AUDIT_EVENTS.OWNER_PROCESS_EXECUTION_TASK_TRANSITIONED, actorId: input.actorId ?? undefined, actorType: input.actorId ? "user" : "system", entityType: "process_execution_task", entityId: task.id, payload: { taskKey: input.taskKey, action: input.action, fromStatus: task.status, toStatus: nextStatus, actorRole: input.actorRole ?? null, delegateToRole: input.delegateToRole ?? null }, visibility: "internal" }, tx);
    return { denied: false as const } satisfies TxResult;
  });

  if (txResult.denied && "conflict" in txResult) {
    return { ok: false, reason: txResult.violations.join("; "), code: "INVALID_TRANSITION" };
  }
  if (txResult.denied) {
    // Denial event emitted outside the transaction so it always persists.
    const { emitStartupAuthorizationDenied } = await import("@/services/owner-strategy/startup-session.service");
    await emitStartupAuthorizationDenied(
      input.workspaceId,
      txResult.sessionId,
      input.actorId ?? null,
      txResult.actionType,
      txResult.violations,
    );
    return { ok: false, reason: `Startup execution gate: ${txResult.violations.join("; ")}`, code: "UNAUTHORIZED" };
  }
  return { ok: true, taskId: task.id, status: nextStatus };
}
