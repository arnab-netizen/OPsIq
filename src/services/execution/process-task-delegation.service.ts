/**
 * Governed link between the finance/process correction engine (ProcessExecutionTask) and delegated execution
 * (DelegatedTask). No third engine: delegation REUSES assignDelegatedTask (authority, location, money, audit, proof
 * requirement), a WorkOrder groups the packages of a breakdown, and completion REUSES completeProcessTask (evidence gate,
 * reassessment) and the existing RECORD_OUTCOME / VERIFY_OUTCOME actions.
 *
 * A source task is either delegated whole (one package, key '') or, with supervisor approval (the acting owner/admin),
 * broken into work packages with their own assignees, evidence and prerequisite packages. Guards:
 *  - the packages' declared amounts must add up to EXACTLY the source task's cost estimate (no understated or inflated
 *    commitment), re-validated against the source row inside the claiming transaction;
 *  - a business-bound source task needs a location linked to that business (an unlinked location is refused) and the
 *    worker must be eligible for it (owner/admin, or scoped to a location of the business; a business with no linked
 *    locations keeps the simple solo case);
 *  - re-delegation is idempotent only for an IDENTICAL request (title, assignee, location, type, amount, dependencies, proof
 *    configuration, evidence mapping); a changed payload is refused, never silently ignored;
 *  - a multi-package breakdown is a governed plan: the WorkOrder is created PLANNING (nothing in it can start), the packages
 *    are created inside ONE database transaction together with the final verification, which checks the whole set against
 *    the stored plan hash and only then flips the WorkOrder to ACTIVE and claims the source task. Any refusal rolls back
 *    everything (A08-F07): a rejected submission leaves no work order, task, proof requirement or audit event. (Earlier
 *    versions committed package by package and left a resumable PLANNING draft; that exposed an assigned task for a
 *    submission that had been refused.) Identical retries of a committed plan stay idempotent;
 *  - completion is bound to that plan VERSION (not to money totals, so zero-cost work is covered): every package of the plan
 *    must exist unchanged, nothing extra may exist, every package is approved-complete with an accepted proof, and each
 *    named source evidence requirement is satisfied by a package that declared it (evidenceFor);
 *  - the business outcome is never auto-recorded.
 */
import { assertTaskKeyNotFinancialSource } from "@/services/owner-mode/financial-execution-guard.service";
import { exposureCentsFromCostEstimate } from "@/domain/owner-mode/approval-execution-binding";
import { assertFinancialLinkCurrent, completeFinancialActionFromDelegatedWork, FinancialLinkRefusedError, isFinancialLinkIdentity } from "@/services/owner-mode/financial-process-link.service";
import { assertAssigneeAtLocation, memberHoldsLocationAccess } from "@/services/workspace/location.service";
import { createHash, randomUUID } from "node:crypto";
import { db } from "@/lib/db";
import { BadRequestError, NotFoundError } from "@/infra/errors";
import { assignDelegatedTask, reportingScopeUserIds, type AssignedTask } from "@/services/execution/task-assignment.service";
import { claimProcessTaskForDelegation, completeProcessTask, type CompleteTaskResult } from "@/services/owner-mode/process-execution-bridge.service";
import { emitAuditEvent } from "@/infra/audit";
import { AUDIT_EVENTS } from "@/domain/constants/audit-events";
import type { Prisma } from "@/generated/prisma/client";
import { DelegatedTaskStatus } from "@/domain/execution/delegated-task";
import { ProofStatus, ProofType, ProofRiskLevel } from "@/domain/execution/proof";

type Tx = {
  processExecutionTask: { findFirst(a: unknown): Promise<unknown>; updateMany(a: unknown): Promise<{ count: number }> };
  workspaceLocation: { findFirst(a: unknown): Promise<unknown>; count(a: unknown): Promise<number> };
  membershipLocationScope: { count(a: unknown): Promise<number> };
  membershipBusinessScope: { count(a: unknown): Promise<number> };
  workspaceMembership: { findFirst(a: unknown): Promise<unknown> };
};
interface SourceRow { id: string; businessId: string | null; status: string; ownerVisibleSummary: string; costEstimate: { toString(): string } | null }

export interface WorkPackageInput {
  /** '' (the default) = the whole task. Otherwise a short stable key, unique within the source task. */
  key?: string;
  title?: string;
  assignedUserId: string;
  locationId?: string | null;
  taskType?: string | null;
  amountCents?: number | null;
  dependsOn?: string[];
  proofType?: ProofType;
  requiredFields?: string[];
  /** Which of the source task's required-evidence items this package's accepted proof satisfies (multi-package plans). */
  evidenceFor?: string[];
}
export interface DelegateProcessTaskInput extends WorkPackageInput { workspaceId: string; actorId: string; taskKey: string }
export interface WorkBreakdownInput { workspaceId: string; actorId: string; taskKey: string; packages: WorkPackageInput[] }

interface PlanPackage { key: string; title: string; assignedUserId: string; locationId: string | null; taskType: string; amountCents: number | null; dependsOn: string[]; proofType: string; requiredFields: string[]; evidenceFor: string[] }
interface Plan { taskKey: string; commitment: number; packages: PlanPackage[] }

function minorUnits(c: { toString(): string } | null): number {
  if (c == null) return 0;
  // Exact decimal -> minor units (no floating-point rounding); anything malformed, sub-cent, negative or beyond the safe integer range is refused.
  let b: bigint | null;
  try { b = exposureCentsFromCostEstimate(c); } catch { throw new BadRequestError("The task's cost estimate is not a valid amount."); }
  if (b === null || b < BigInt(0) || b > BigInt(Number.MAX_SAFE_INTEGER)) throw new BadRequestError("The task's cost estimate is not a valid amount.");
  return Number(b);
}
const PACKAGE_KEY = /^[a-z0-9][a-z0-9_-]{0,39}$/;
const sorted = (a: string[] | undefined) => [...new Set(a ?? [])].sort();
/** Key-order-independent JSON (Postgres jsonb does not preserve key order), so a stored plan re-hashes identically. */
const canon = (v: unknown): string => Array.isArray(v) ? `[${v.map(canon).join(",")}]` : v && typeof v === "object" ? `{${Object.keys(v as object).sort().map((k) => `${JSON.stringify(k)}:${canon((v as Record<string, unknown>)[k])}`).join(",")}}` : JSON.stringify(v ?? null);
const planHashOf = (p: Plan) => createHash("sha256").update(canon({ ...p, packages: [...p.packages].sort((x, y) => x.key.localeCompare(y.key)) })).digest("hex");

/** Deterministic WorkOrder id for a source task: the same breakdown always resolves to the same grouping (idempotent). */
function workOrderIdFor(workspaceId: string, taskKey: string): string {
  const h = createHash("sha256").update(`wo:${workspaceId}:${taskKey}`).digest("hex");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

function validatePlan(pkgs: PlanPackage[], commitment: number, requiredEvidence: string[]): void {
  if (pkgs.length === 0 || pkgs.length > 20) throw new BadRequestError("A breakdown needs between 1 and 20 work packages.");
  const single = pkgs.length === 1 && pkgs[0].key === "";
  const keys = pkgs.map((p) => p.key);
  if (!single) for (const k of keys) if (!PACKAGE_KEY.test(k)) throw new BadRequestError("Each work package needs a short key (letters, digits, - or _).");
  if (new Set(keys).size !== keys.length) throw new BadRequestError("Work package keys must be unique.");
  const deps = new Map(pkgs.map((p) => [p.key, p.dependsOn]));
  for (const [k, ds] of deps) for (const d of ds) if (d === k || !deps.has(d)) throw new BadRequestError("A package can only depend on other packages of the same breakdown.");
  const state = new Map<string, number>();
  const visit = (k: string) => { if (state.get(k) === 2) return; if (state.get(k) === 1) throw new BadRequestError("Work package dependencies contain a loop."); state.set(k, 1); for (const d of deps.get(k) ?? []) visit(d); state.set(k, 2); };
  for (const k of deps.keys()) visit(k);
  const total = pkgs.reduce((a, p) => a + (p.amountCents ?? 0), 0);
  if (total !== commitment) throw new BadRequestError(commitment === 0 ? "This task carries no money; packages cannot declare an amount." : "The packages' amounts must add up to exactly the task's approved cost estimate.");
  if (!single) {
    const covered = new Set(pkgs.flatMap((p) => p.evidenceFor));
    for (const e of covered) if (!requiredEvidence.includes(e)) throw new BadRequestError("A package names evidence the task does not require.");
    for (const r of requiredEvidence) if (!covered.has(r)) throw new BadRequestError("Every evidence requirement of the task must be assigned to a package.");
  }
}

/** Business scope: an ACTIVE location linked to the business, and a worker eligible for it. */
export async function assertBusinessEligibility(tx: Tx, workspaceId: string, businessId: string | null, workerId: string, locationId: string | null | undefined): Promise<void> {
  if (!businessId) return;
  const activeSite = { status: "ACTIVE", archivedAt: null };
  if (locationId) {
    const loc = (await tx.workspaceLocation.findFirst({ where: { id: locationId, workspaceId }, select: { businessId: true, status: true, archivedAt: true } })) as { businessId: string | null; status: string; archivedAt: Date | null } | null;
    if (!loc) throw new BadRequestError("That location is not in this workspace.");
    if (loc.businessId !== businessId) throw new BadRequestError(loc.businessId ? "That location belongs to a different business." : "That location is not linked to this business.");
    if (loc.status !== "ACTIVE" || loc.archivedAt) throw new BadRequestError("That location is no longer active.");
    return;
  }
  const w = (await tx.workspaceMembership.findFirst({ where: { workspaceId, userId: workerId, isActive: true, suspendedAt: null, offboardedAt: null }, select: { role: true } })) as { role: string } | null;
  const linked = await tx.workspaceLocation.count({ where: { workspaceId, businessId, ...activeSite } });
  // A business WITHOUT active sites is no longer open to every member: it needs an owner/admin or an explicit whole-business scope.
  if (linked === 0 && w && (w.role === "owner" || w.role === "admin")) return;
  if (!w) throw new BadRequestError("That person is not eligible for this business.");
  if (w.role === "owner" || w.role === "admin") return;
  // Explicit whole-business assignment (an ACTIVE business of this workspace), independent of sites and inherited by future sites.
  if ((await tx.membershipBusinessScope.count({ where: { workspaceId, userId: workerId, businessId, business: { isActive: true } } })) > 0) return;
  if (linked === 0) throw new BadRequestError("That person is not eligible for this business.");
  const scoped = await tx.membershipLocationScope.count({ where: { workspaceId, userId: workerId, location: { businessId, ...activeSite } } });
  if (scoped === 0) throw new BadRequestError("That person is not eligible for this business.");
}

/**
 * A-08: the person BREAKING DOWN work must themselves be inside its business and site scope, not only the assignees.
 * Reads already apply this (the supervisor listing hides out-of-scope tasks); the write path must too. An out-of-scope
 * caller receives exactly the answer for a task that does not exist, so a task key is never an existence oracle.
 * Owner/admin remain unscoped by the location rule (assertBusinessEligibility / assertAssigneeAtLocation).
 */
export async function assertActorMayPlanTask(workspaceId: string, actorId: string, taskKey: string, locationIds: ReadonlyArray<string | null | undefined>): Promise<void> {
  const src = (await db.processExecutionTask.findFirst({ where: { workspaceId, taskKey }, select: { businessId: true } })) as { businessId: string | null } | null;
  if (!src) throw new NotFoundError("ProcessExecutionTask", taskKey);
  try {
    await assertBusinessEligibility(db as never, workspaceId, src.businessId, actorId, null);
    for (const loc of new Set(locationIds.filter((l): l is string => !!l))) await assertAssigneeAtLocation(db as never, workspaceId, actorId, loc);
  } catch (e) {
    if (e instanceof BadRequestError) throw new NotFoundError("ProcessExecutionTask", taskKey);
    throw e;
  }
}

/** Re-check the worker/location against the source task's business (start, reassignment). */
export async function assertTaskBusinessEligibility(tx: Tx, workspaceId: string, taskKey: string, workerId: string, locationId: string | null | undefined): Promise<void> {
  const src = (await tx.processExecutionTask.findFirst({ where: { workspaceId, taskKey }, select: { businessId: true } })) as { businessId: string | null } | null;
  if (src) await assertBusinessEligibility(tx, workspaceId, src.businessId, workerId, locationId);
}

/** A package of a multi-package plan cannot start until its WorkOrder is ACTIVE (the whole plan verified and approved). */
export async function assertWorkPlanActive(tx: { workOrder: { findFirst(a: unknown): Promise<unknown> } }, workspaceId: string, _taskKey: string, workOrderId: string | null): Promise<void> {
  if (!workOrderId) return;
  const wo = (await tx.workOrder.findFirst({ where: { id: workOrderId, workspaceId }, select: { status: true } })) as { status: string } | null;
  if (!wo || wo.status !== "ACTIVE") throw new BadRequestError("This work plan is not complete and approved yet.");
}

type RowMatch = { title: string; assignedUserId: string | null; locationId: string | null; taskType: string | null; amountCents: bigint | null; dependsOnPackageKeys: string[]; workPackageKey: string };
const rowMatchesPlan = (r: RowMatch, p: PlanPackage, checkAssignee: boolean) =>
  r.title === p.title && (!checkAssignee || r.assignedUserId === p.assignedUserId) && (r.locationId ?? null) === p.locationId && r.taskType === p.taskType
  && (r.amountCents ?? null) === (p.amountCents === null ? null : BigInt(p.amountCents)) && sorted(r.dependsOnPackageKeys).join("|") === p.dependsOn.join("|");
const rowSelect = { id: true, status: true, title: true, assignedUserId: true, locationId: true, taskType: true, amountCents: true, dependsOnPackageKeys: true, workPackageKey: true, workOrderId: true, proofRequirementId: true } as const;
type PkgRow = RowMatch & { id: string; status: string; workOrderId: string | null; proofRequirementId: string | null };

async function proofConfigMatches(workspaceId: string, row: PkgRow, p: PlanPackage, client: { proofRequirement: { findFirst(a: unknown): Promise<unknown> } } = db as never): Promise<boolean> {
  if (!row.proofRequirementId) return false;
  const pr = (await client.proofRequirement.findFirst({ where: { id: row.proofRequirementId, workspaceId }, select: { proofType: true, requiredFields: true } })) as { proofType: string; requiredFields: unknown } | null;
  return !!pr && pr.proofType === p.proofType && sorted(pr.requiredFields as string[]).join("|") === p.requiredFields.join("|");
}

export async function planProcessWorkBreakdown(input: WorkBreakdownInput): Promise<{ packages: Array<AssignedTask & { key: string; alreadyDelegated: boolean }>; workOrderId: string | null }> {
  await assertTaskKeyNotFinancialSource(db, input.workspaceId, input.taskKey);
  const src = (await db.processExecutionTask.findFirst({ where: { workspaceId: input.workspaceId, taskKey: input.taskKey }, select: { id: true, businessId: true, status: true, ownerVisibleSummary: true, costEstimate: true, requiredEvidence: true, sourceFamily: true, sourceFindingKey: true } })) as (SourceRow & { requiredEvidence: string[]; sourceFamily: string; sourceFindingKey: string }) | null;
  if (!src) throw new NotFoundError("ProcessExecutionTask", input.taskKey);
  const finLink = { workspaceId: input.workspaceId, sourceFamily: src.sourceFamily, sourceFindingKey: src.sourceFindingKey, businessId: src.businessId, costEstimate: src.costEstimate };
  await assertFinancialLinkCurrent(db as never, finLink);
  const commitment = minorUnits(src.costEstimate);
  const plan: Plan = { taskKey: input.taskKey, commitment, packages: input.packages.map((p) => ({
    key: p.key ?? "", title: (p.title ?? src.ownerVisibleSummary).slice(0, 200), assignedUserId: p.assignedUserId, locationId: p.locationId ?? null,
    taskType: p.taskType ?? "process_correction", amountCents: p.amountCents && p.amountCents > 0 ? p.amountCents : null, dependsOn: sorted(p.dependsOn),
    proofType: p.proofType ?? ProofType.DOCUMENT, requiredFields: sorted(p.requiredFields ?? ["note"]), evidenceFor: sorted(p.evidenceFor) })) };
  validatePlan(plan.packages, commitment, src.requiredEvidence ?? []);
  const single = plan.packages.length === 1 && plan.packages[0].key === "";
  const hash = planHashOf(plan);
  const workOrderId = single ? null : workOrderIdFor(input.workspaceId, input.taskKey);

  // ONE database transaction for the whole submission (work order, every package, every proof requirement, every audit
  // event and the final activation). A refusal or failure in ANY package, or a concurrent change of authority, rolls
  // everything back: a rejected submission leaves no work order, no assigned task, no proof, no audit event and no
  // notification-triggering row. A retry of an identical, already-committed plan is idempotent (alreadyDelegated).
  return db.$transaction(async (rawTx: Prisma.TransactionClient) => {
    const tx = rawTx as Prisma.TransactionClient;
    const inner = { db: { $transaction: async <T,>(fn: (t: never) => Promise<T>) => fn(tx as never) }, uuid: () => randomUUID(), now: () => new Date() };
    if (workOrderId) {
      const existing = (await tx.workOrder.findFirst({ where: { id: workOrderId, workspaceId: input.workspaceId }, select: { planHash: true } })) as { planHash: string | null } | null;
      if (existing && existing.planHash !== hash) throw new BadRequestError("This work is already planned with different details.");
      if (!existing) await tx.workOrder.create({ data: { id: workOrderId, workspaceId: input.workspaceId, title: src.ownerVisibleSummary.slice(0, 200), status: "PLANNING", createdByUserId: input.actorId, plan: plan as never, planHash: hash, updatedAt: new Date() } });
    }
    const out: Array<AssignedTask & { key: string; alreadyDelegated: boolean }> = [];
    for (const p of plan.packages) {
      const existing = (await tx.delegatedTask.findFirst({ where: { workspaceId: input.workspaceId, processExecutionTaskKey: input.taskKey, workPackageKey: p.key }, select: rowSelect })) as PkgRow | null;
      if (existing) {
        if (!rowMatchesPlan(existing, p, true) || !(await proofConfigMatches(input.workspaceId, existing, p, tx))) throw new BadRequestError("This work is already delegated with different details.");
        const proof = await tx.proof.findFirst({ where: { taskId: existing.id, workspaceId: input.workspaceId }, orderBy: { createdAt: "desc" }, select: { id: true } });
        out.push({ taskId: existing.id, workspaceId: input.workspaceId, status: existing.status as DelegatedTaskStatus, proofRequirementId: existing.proofRequirementId, proofId: proof?.id ?? null, key: p.key, alreadyDelegated: true });
        continue;
      }
      try {
        const r = await assignDelegatedTask({
          workspaceId: input.workspaceId, actorId: input.actorId, title: p.title, assignedUserId: p.assignedUserId, locationId: p.locationId, taskType: p.taskType, amountCents: p.amountCents,
          processExecutionTaskKey: input.taskKey, workPackageKey: p.key, workOrderId, dependsOnPackageKeys: p.dependsOn,
          requireProof: { proofType: p.proofType as ProofType, requiredFields: p.requiredFields, riskLevel: p.amountCents ? ProofRiskLevel.MEDIUM : ProofRiskLevel.LOW },
          inTx: async (innerTx) => {
            const t = innerTx as Tx;
            const claimed = await claimProcessTaskForDelegation(t, input.workspaceId, input.taskKey, new Date(), { flip: single });
            if ("error" in claimed) throw new BadRequestError(claimed.error);
            if (minorUnits(claimed.costEstimate) !== commitment || claimed.businessId !== src.businessId) throw new BadRequestError("The task changed while it was being delegated; reload and retry.");
            await assertFinancialLinkCurrent(innerTx as never, { ...finLink, costEstimate: claimed.costEstimate }, { inTransaction: true });
            await assertBusinessEligibility(t, input.workspaceId, claimed.businessId, p.assignedUserId, p.locationId);
          },
        }, inner as never);
        out.push({ ...r, key: p.key, alreadyDelegated: false });
      } catch (e) {
        if ((e as { code?: string })?.code === "P2002") throw new BadRequestError("This work is already delegated.");
        throw e;
      }
    }
    if (workOrderId) await activateWorkPlan(input.workspaceId, input.actorId, input.taskKey, workOrderId, plan, hash, tx);
    return { packages: out, workOrderId };
  }, { maxWait: 30000, timeout: 60000 });
}

/** The single atomic step that makes a multi-package plan executable: the stored plan, the rows and the source must all agree. */
async function activateWorkPlan(workspaceId: string, actorId: string, taskKey: string, workOrderId: string, plan: Plan, hash: string, outer: Prisma.TransactionClient): Promise<void> {
  await (async (tx: Prisma.TransactionClient) => {
    const wo = await tx.workOrder.findFirst({ where: { id: workOrderId, workspaceId }, select: { status: true, planHash: true } });
    if (!wo || wo.planHash !== hash) throw new BadRequestError("This work is already planned with different details.");
    if (wo.status === "ACTIVE") return;
    const rows = (await tx.delegatedTask.findMany({ where: { workspaceId, processExecutionTaskKey: taskKey }, select: rowSelect })) as PkgRow[];
    if (rows.length !== plan.packages.length) throw new BadRequestError("The work plan is incomplete or has extra packages.");
    for (const p of plan.packages) {
      const r = rows.find((x) => x.workPackageKey === p.key);
      if (!r || r.workOrderId !== workOrderId || !rowMatchesPlan(r, p, true)) throw new BadRequestError("The work plan does not match its packages.");
    }
    const claimed = await claimProcessTaskForDelegation(tx as never, workspaceId, taskKey, new Date());
    if ("error" in claimed) throw new BadRequestError(claimed.error);
    if (minorUnits(claimed.costEstimate) !== plan.commitment) throw new BadRequestError("The task changed while it was being planned; reload and retry.");
    const fam = await tx.processExecutionTask.findFirst({ where: { workspaceId, taskKey }, select: { sourceFamily: true, sourceFindingKey: true, businessId: true, costEstimate: true } });
    if (fam) await assertFinancialLinkCurrent(tx as never, { workspaceId, ...fam }, { inTransaction: true });
    const flipped = await tx.workOrder.updateMany({ where: { id: workOrderId, workspaceId, status: "PLANNING", planHash: hash }, data: { status: "ACTIVE", updatedAt: new Date() } });
    if (flipped.count !== 1) throw new BadRequestError("The work plan changed while it was being activated; reload and retry.");
    await emitAuditEvent({ eventName: AUDIT_EVENTS.TASK_ASSIGNED, actorId, workspaceId, entityType: "work_order", entityId: workOrderId, payload: { workPlanActivated: true, taskKey, planHash: hash, packages: plan.packages.map((p) => p.key) } }, tx as never);
  })(outer);
}

/** Whole-task delegation: a breakdown of one undivided package. */
export async function delegateProcessTask(input: DelegateProcessTaskInput): Promise<AssignedTask & { alreadyDelegated: boolean }> {
  const { workspaceId, actorId, taskKey, ...pkg } = input;
  // Whole-task delegation carries the source's own commitment unless the caller states it (and a stated amount must match).
  const src = (await db.processExecutionTask.findFirst({ where: { workspaceId, taskKey }, select: { costEstimate: true } })) as { costEstimate: { toString(): string } | null } | null;
  if (!src) throw new NotFoundError("ProcessExecutionTask", taskKey);
  const amountCents = pkg.amountCents == null ? minorUnits(src.costEstimate) : pkg.amountCents;
  const r = await planProcessWorkBreakdown({ workspaceId, actorId, taskKey, packages: [{ ...pkg, amountCents, key: "" }] });
  return r.packages[0];
}

export type FinalizeResult = CompleteTaskResult | { ok: false; reason: string; code: "INVALID_TRANSITION" | "NOT_FOUND_OR_FORBIDDEN" | "EVIDENCE_REQUIRED" | "SEPARATION_OF_DUTY" };
const REALLY_COMPLETED = new Set(["COMPLETED", "OUTCOME_RECORDED", "OUTCOME_DISPUTED", "OUTCOME_VERIFIED"]);

/**
 * The completing transaction of delegated FINANCIAL work (finance/budget action completion). Everything finalization read before its transaction
 * is read again here, after the rows it depends on are locked, so no competing writer can change a checked fact before this transaction commits.
 * Lock order (deterministic, shared by the writers named): memberships of the workspace (FOR SHARE; every membership/reporting-line/suspension
 * writer UPDATEs a membership row) -> workspace-location advisory lock (SHARED; every site/scope writer holds it exclusively) -> process task row ->
 * work order row -> package rows (by id) -> proof rows (by id). The caller already holds the source action row and the latest approval row.
 * Refusals are FinancialLinkRefusedError with a stable code. Returns the accepted proof id per package key.
 */
/** Whoever started, blocked or submitted any package (immutable status events), not only the current assignee. */
async function financialPackageParticipantsLocal(tx: Prisma.TransactionClient, workspaceId: string, rows: PkgRow[], actorId: string): Promise<boolean> {
  if (rows.length === 0) return false;
  const evts = (await tx.auditEvent.findMany({ where: { workspaceId, actorId, entityType: "delegated_task", entityId: { in: rows.map((r) => r.id) }, eventName: AUDIT_EVENTS.TASK_STATUS_CHANGED }, select: { payload: true } })) as Array<{ payload: unknown }>;
  return evts.some((e) => ["IN_PROGRESS", "BLOCKED", "PROOF_SUBMITTED", "COMPLETED_PENDING_REVIEW"].includes((e.payload as { toStatus?: string } | null)?.toStatus ?? ""));
}

export async function assertDelegatedClosureCurrent(tx: Prisma.TransactionClient, i: { workspaceId: string; taskKey: string; actorId: string; businessId: string | null; requiredEvidence: string[]; exposureCents: bigint }): Promise<Map<string, string>> {
  const { lockWorkspaceLocationsShared } = await import("@/services/workspace/location.service");
  const { workspaceId, taskKey } = i;
  await tx.$queryRaw`SELECT id FROM workspace_memberships WHERE workspace_id = ${workspaceId}::uuid FOR SHARE`;
  await lockWorkspaceLocationsShared(tx, workspaceId);
  const me = (await tx.workspaceMembership.findFirst({ where: { workspaceId, userId: i.actorId, isActive: true, suspendedAt: null, offboardedAt: null }, select: { role: true } })) as { role: string } | null;
  if (!me) throw new FinancialLinkRefusedError("FINALIZER_NOT_ACTIVE", "The person completing this work is no longer an active member of the workspace.");
  await tx.$queryRaw`SELECT id FROM process_execution_tasks WHERE workspace_id = ${workspaceId}::uuid AND task_key = ${taskKey} FOR UPDATE`;
  const first = (await tx.delegatedTask.findMany({ where: { workspaceId, processExecutionTaskKey: taskKey }, select: { id: true, workOrderId: true } })) as Array<{ id: string; workOrderId: string | null }>;
  const woId = first.find((r) => r.workOrderId)?.workOrderId ?? null;
  if (woId) await tx.$queryRaw`SELECT id FROM work_orders WHERE id = ${woId}::uuid AND workspace_id = ${workspaceId}::uuid FOR SHARE`;
  if (first.length > 0) await tx.$queryRaw`SELECT id FROM delegated_tasks WHERE workspace_id = ${workspaceId}::uuid AND process_execution_task_key = ${taskKey} ORDER BY id FOR UPDATE`;
  if (first.length > 0) await tx.$queryRaw`SELECT id FROM proofs WHERE workspace_id = ${workspaceId}::uuid AND task_id = ANY(${first.map((r) => r.id)}::uuid[]) ORDER BY id FOR SHARE`;
  const rows = (await tx.delegatedTask.findMany({ where: { workspaceId, processExecutionTaskKey: taskKey }, select: rowSelect })) as PkgRow[];
  const refuse = (code: string, msg: string) => new FinancialLinkRefusedError(code, msg);

  // approved plan identity and integrity
  let plan: Plan | null = null;
  if (woId) {
    const wo = (await tx.workOrder.findFirst({ where: { id: woId, workspaceId }, select: { status: true, plan: true, planHash: true } })) as { status: string; plan: unknown; planHash: string | null } | null;
    if (!wo || wo.status !== "ACTIVE" || !wo.plan || wo.planHash !== planHashOf(wo.plan as Plan)) throw refuse("PLAN_NOT_APPROVED", "The work plan is not complete and approved.");
    plan = wo.plan as Plan;
    if (rows.length !== plan.packages.length || rows.some((r) => r.workOrderId !== woId)) throw refuse("PLAN_PACKAGES_CHANGED", "The work breakdown is incomplete or has unapproved packages.");
    for (const p of plan.packages) { const r = rows.find((x) => x.workPackageKey === p.key); if (!r || !rowMatchesPlan(r, p, false)) throw refuse("PLAN_PACKAGES_CHANGED", "A work package no longer matches the approved plan."); }
    if (BigInt(plan.commitment ?? 0) !== i.exposureCents) throw refuse("EXPOSURE_CHANGED", "The approved plan was made for a different amount; the owner must re-plan it.");
  } else if (!(rows.length === 1 && rows[0].workPackageKey === "" && !rows[0].workOrderId)) {
    throw refuse("PLAN_PACKAGES_CHANGED", "The work breakdown is incomplete.");
  }
  // the live packages (not cancelled/expired) must still add up to the committed exposure, whatever the plan once said
  const live = rows.filter((r) => r.status !== "CANCELLED" && r.status !== "EXPIRED");
  if (live.reduce((a, r) => a + (r.amountCents ?? BigInt(0)), BigInt(0)) !== i.exposureCents) throw refuse("PACKAGE_TOTAL_CHANGED", "The work packages no longer add up to the action's committed exposure; the owner must re-plan.");
  if (live.some((r) => r.status !== DelegatedTaskStatus.APPROVED_COMPLETE)) throw refuse("PACKAGES_INCOMPLETE", "This action's work packages are not all approved complete, so the action cannot be completed yet.");

  // accepted proofs, required-evidence coverage
  const proofs = new Map<string, string>();
  for (const r of live) {
    const proof = (await tx.proof.findFirst({ where: { taskId: r.id, workspaceId, status: ProofStatus.ACCEPTED }, orderBy: [{ createdAt: "desc" }, { id: "desc" }], select: { id: true } })) as { id: string } | null;
    if (!proof) throw refuse("PACKAGE_PROOF_MISSING", "A work package of this action has no accepted proof, so the action cannot be completed yet.");
    proofs.set(r.workPackageKey, proof.id);
  }
  if (plan) {
    const covered = new Set(plan.packages.flatMap((p) => p.evidenceFor));
    for (const item of i.requiredEvidence) if (!covered.has(item)) throw refuse("EVIDENCE_NOT_COVERED", "A required evidence item is not covered by any accepted work package.");
  }

  // the finalizer: independence and authorised scope (owner is unrestricted by the reporting rule and by sites)
  if (me.role !== "owner") {
    if (rows.some((r) => r.assignedUserId === i.actorId) || (await financialPackageParticipantsLocal(tx, workspaceId, rows, i.actorId))) throw refuse("SEPARATION_OF_DUTY", "The person who did the packaged work cannot close it.");
    const reporting = await reportingScopeUserIds(tx as never, workspaceId, { id: i.actorId, role: me.role });
    if (reporting !== null && rows.some((r) => r.assignedUserId !== null && !reporting.has(r.assignedUserId))) throw refuse("OUT_OF_SCOPE", "Some of this work is outside your authorised scope.");
    if (me.role !== "admin") {
      try { await assertBusinessEligibility(tx as unknown as Tx, workspaceId, i.businessId, i.actorId, null); } catch (e) { if (e instanceof BadRequestError) throw refuse("OUT_OF_SCOPE", "This work is outside your authorised scope."); throw e; }
      for (const locId of new Set(rows.map((r) => r.locationId).filter((l): l is string => !!l))) {
        // The ONE site-access rule (location.service): an explicit site scope OR a whole-business scope on the site's active business; an archived site grants nothing.
        let holds = false;
        try { holds = await memberHoldsLocationAccess(tx as never, workspaceId, i.actorId, locId); } catch (e) { if (!(e instanceof BadRequestError)) throw e; }
        if (!holds) throw refuse("OUT_OF_SCOPE", "Some of this work is at a location outside your authorised scope.");
      }
    }
  }
  return proofs;
}

/**
 * Close the source task from the delegated work. Bound to the approved plan VERSION: the stored plan must be ACTIVE, every
 * package must exist unchanged (only the assignee may differ, through an audited reassignment), nothing extra may exist and
 * every package must be approved-complete with an accepted proof. Each source evidence requirement is satisfied only through
 * a package that declared it. Idempotent only for a source that is really completed; any other non-open state is refused.
 */
/**
 * `requireIndependentFinalizer` is set for delegated (supervisor) closure: the finaliser may not be an assignee of any
 * package being closed. Owner closure leaves it off, so a solo operator can still close their own work.
 */
export async function finalizeDelegatedProcessTask(input: { workspaceId: string; delegatedTaskId: string; actorId: string; actorRole: string; requireIndependentFinalizer?: boolean; enforceActorScope?: boolean }): Promise<FinalizeResult & { alreadyCompleted?: boolean }> {
  const dt = (await db.delegatedTask.findFirst({ where: { id: input.delegatedTaskId, workspaceId: input.workspaceId }, select: { processExecutionTaskKey: true } })) as { processExecutionTaskKey: string | null } | null;
  if (!dt || !dt.processExecutionTaskKey) return { ok: false, reason: "No linked process task.", code: "NOT_FOUND_OR_FORBIDDEN" };
  const taskKey = dt.processExecutionTaskKey;
  await assertTaskKeyNotFinancialSource(db, input.workspaceId, taskKey);
  const src = (await db.processExecutionTask.findFirst({ where: { workspaceId: input.workspaceId, taskKey }, select: { id: true, businessId: true, status: true, costEstimate: true, sourceFamily: true, sourceFindingKey: true } })) as { id: string; businessId: string | null; status: string; costEstimate: { toString(): string } | null; sourceFamily: string; sourceFindingKey: string } | null;
  if (!src) return { ok: false, reason: "No linked process task.", code: "NOT_FOUND_OR_FORBIDDEN" };
  const rows = (await db.delegatedTask.findMany({ where: { workspaceId: input.workspaceId, processExecutionTaskKey: taskKey }, select: rowSelect })) as PkgRow[];
  if (input.enforceActorScope) {
    // A supervisor may close only work inside their authorised scope: the reporting-line subtree of every assignee and,
    // where a package is tied to a location, a location they are scoped to (owner/admin are unscoped by the location
    // rule; the owner is unrestricted by the reporting rule). Reuses the assignment-time policies unchanged; the reason is
    // deliberately generic so an out-of-scope task's state is never disclosed. Checked before any plan/proof detail.
    // An out-of-scope caller receives exactly the answer for a task that does not exist (authority before disclosure:
    // completed / invalid-state / plan / proof information is never observable outside scope).
    const outOfScope: FinalizeResult = { ok: false, reason: "No linked process task.", code: "NOT_FOUND_OR_FORBIDDEN" };
    const me = (await db.workspaceMembership.findFirst({ where: { workspaceId: input.workspaceId, userId: input.actorId, isActive: true, suspendedAt: null, offboardedAt: null }, select: { role: true } })) as { role: string } | null;
    if (!me) return outOfScope;
    const reporting = await reportingScopeUserIds(db as never, input.workspaceId, { id: input.actorId, role: me.role });
    if (reporting !== null && rows.some((r) => r.assignedUserId !== null && !reporting.has(r.assignedUserId))) return outOfScope;
    if (me.role !== "owner" && me.role !== "admin") {
      // Business scope: when the task's business has active sites, the supervisor must be scoped to one of them (the same rule that gates the worker).
      try { await assertBusinessEligibility(db as never, input.workspaceId, src.businessId, input.actorId, null); } catch (e) { if (e instanceof BadRequestError) return outOfScope; throw e; }
      for (const locId of new Set(rows.map((r) => r.locationId).filter((l): l is string => !!l))) {
        try { if (!(await memberHoldsLocationAccess(db as never, input.workspaceId, input.actorId, locId))) return outOfScope; } catch (e) { if (e instanceof BadRequestError) return outOfScope; throw e; }
      }
    }
  }
  if (REALLY_COMPLETED.has(src.status)) return { ok: true, taskId: src.id, reassessmentId: null, alreadyCompleted: true };
  if (src.status !== "IN_PROGRESS") return { ok: false, reason: `The task is ${src.status.toLowerCase()} and cannot be completed from delegated work.`, code: "INVALID_TRANSITION" };
  // After the replay answer (a completed action is not "stale") and the scope checks: the linked financial source must still authorise the closure.
  await assertFinancialLinkCurrent(db as never, { workspaceId: input.workspaceId, sourceFamily: src.sourceFamily, sourceFindingKey: src.sourceFindingKey, businessId: src.businessId, costEstimate: src.costEstimate });
  const incomplete = (reason: string): FinalizeResult => ({ ok: false, reason, code: "INVALID_TRANSITION" });
  let plan: Plan | null = null;
  const woId = rows.find((r) => r.workOrderId)?.workOrderId ?? null;
  if (woId) {
    const wo = (await db.workOrder.findFirst({ where: { id: woId, workspaceId: input.workspaceId }, select: { status: true, plan: true, planHash: true } })) as { status: string; plan: unknown; planHash: string | null } | null;
    if (!wo || wo.status !== "ACTIVE" || !wo.plan || wo.planHash !== planHashOf(wo.plan as Plan)) return incomplete("The work plan is not complete and approved.");
    plan = wo.plan as Plan;
    if (rows.length !== plan.packages.length || rows.some((r) => r.workOrderId !== woId)) return incomplete("The work breakdown is incomplete or has unapproved packages.");
    for (const p of plan.packages) { const r = rows.find((x) => x.workPackageKey === p.key); if (!r || !rowMatchesPlan(r, p, false)) return incomplete("A work package no longer matches the approved plan."); }
  } else if (!(rows.length === 1 && rows[0].workPackageKey === "" && !rows[0].workOrderId)) {
    return incomplete("The work breakdown is incomplete.");
  }
  if (rows.some((r) => r.status !== DelegatedTaskStatus.APPROVED_COMPLETE)) return incomplete("Not all delegated work has been approved complete.");
  if (input.requireIndependentFinalizer && rows.some((r) => r.assignedUserId === input.actorId)) {
    return { ok: false, reason: "The person who did the work cannot close it.", code: "SEPARATION_OF_DUTY" };
  }
  const refs: string[] = [];
  for (const r of rows) {
    const proof = (await db.proof.findFirst({ where: { taskId: r.id, workspaceId: input.workspaceId, status: ProofStatus.ACCEPTED }, orderBy: { createdAt: "desc" }, select: { id: true } })) as { id: string } | null;
    if (!proof) return { ok: false, reason: "A work package has no accepted proof.", code: "EVIDENCE_REQUIRED" };
    const covers = plan?.packages.find((p) => p.key === r.workPackageKey)?.evidenceFor ?? [];
    if (covers.length === 0) refs.push(`delegated-proof:${proof.id}`);
    else for (const item of covers) refs.push(`delegated-proof:${proof.id}#${item}`);
  }
  if (isFinancialLinkIdentity(src.sourceFamily, taskKey)) {
    // Accepted package proofs feed the canonical finance/budget completion; the linked task is completed by that same transaction.
    try {
      const r = await completeFinancialActionFromDelegatedWork({ workspaceId: input.workspaceId, actorId: input.actorId, actionId: src.sourceFindingKey, evidenceRefs: refs, notes: `Executed via ${rows.length} delegated work package(s)` });
      return { ok: true, taskId: src.id, reassessmentId: null, ...(r.alreadyCompleted ? { alreadyCompleted: true } : {}) };
    } catch (e) {
      if (e instanceof FinancialLinkRefusedError) return { ok: false, reason: e.message, code: e.reason === "PACKAGE_PROOF_MISSING" ? "EVIDENCE_REQUIRED" : "INVALID_TRANSITION" };
      throw e;
    }
  }
  return completeProcessTask({ workspaceId: input.workspaceId, businessId: src.businessId, actorId: input.actorId, actorRole: input.actorRole, taskKey, evidenceRefs: refs, outcomeNotes: `Executed via ${rows.length} delegated work package(s)` });
}
