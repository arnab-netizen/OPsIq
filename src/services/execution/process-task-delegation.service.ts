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
 *  - re-delegation is idempotent only for an IDENTICAL request; a changed payload is refused, never silently ignored;
 *  - the source closes only when EVERY package is approved-complete with an accepted proof, one distinct evidence item per
 *    package, so the source task's own evidence requirement still applies; the business outcome is never auto-recorded.
 */
import { createHash } from "node:crypto";
import { db } from "@/lib/db";
import { BadRequestError, NotFoundError } from "@/infra/errors";
import { assignDelegatedTask, type AssignedTask } from "@/services/execution/task-assignment.service";
import { claimProcessTaskForDelegation, completeProcessTask, type CompleteTaskResult } from "@/services/owner-mode/process-execution-bridge.service";
import { DelegatedTaskStatus } from "@/domain/execution/delegated-task";
import { ProofStatus, ProofType, ProofRiskLevel } from "@/domain/execution/proof";

type Tx = {
  processExecutionTask: { findFirst(a: unknown): Promise<unknown>; updateMany(a: unknown): Promise<{ count: number }> };
  workspaceLocation: { findFirst(a: unknown): Promise<unknown>; count(a: unknown): Promise<number> };
  membershipLocationScope: { count(a: unknown): Promise<number> };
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
}
export interface DelegateProcessTaskInput extends WorkPackageInput { workspaceId: string; actorId: string; taskKey: string }
export interface WorkBreakdownInput { workspaceId: string; actorId: string; taskKey: string; packages: WorkPackageInput[] }

function minorUnits(c: { toString(): string } | null): number {
  if (c == null) return 0;
  const n = Math.round(Number(c.toString()) * 100);
  if (!Number.isSafeInteger(n) || n < 0) throw new BadRequestError("The task's cost estimate is not a valid amount.");
  return n;
}
const PACKAGE_KEY = /^[a-z0-9][a-z0-9_-]{0,39}$/;

/** Deterministic WorkOrder id for a source task: the same breakdown always resolves to the same grouping (idempotent). */
function workOrderIdFor(workspaceId: string, taskKey: string): string {
  const h = createHash("sha256").update(`wo:${workspaceId}:${taskKey}`).digest("hex");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

function validatePlan(pkgs: WorkPackageInput[], commitment: number): void {
  if (pkgs.length === 0 || pkgs.length > 20) throw new BadRequestError("A breakdown needs between 1 and 20 work packages.");
  const single = pkgs.length === 1 && (pkgs[0].key ?? "") === "";
  const keys = pkgs.map((p) => p.key ?? "");
  if (!single) for (const k of keys) if (!PACKAGE_KEY.test(k)) throw new BadRequestError("Each work package needs a short key (letters, digits, - or _).");
  if (new Set(keys).size !== keys.length) throw new BadRequestError("Work package keys must be unique.");
  const deps = new Map(pkgs.map((p) => [p.key ?? "", p.dependsOn ?? []]));
  for (const [k, ds] of deps) for (const d of ds) if (d === k || !deps.has(d)) throw new BadRequestError("A package can only depend on other packages of the same breakdown.");
  // cycle check (depth-first)
  const state = new Map<string, number>();
  const visit = (k: string) => { if (state.get(k) === 2) return; if (state.get(k) === 1) throw new BadRequestError("Work package dependencies contain a loop."); state.set(k, 1); for (const d of deps.get(k) ?? []) visit(d); state.set(k, 2); };
  for (const k of deps.keys()) visit(k);
  const total = pkgs.reduce((a, p) => a + (p.amountCents ?? 0), 0);
  if (total !== commitment) throw new BadRequestError(commitment === 0 ? "This task carries no money; packages cannot declare an amount." : "The packages' amounts must add up to exactly the task's approved cost estimate.");
}

/** Business scope: location linkage and worker eligibility, evaluated inside the claiming transaction. */
async function assertBusinessEligibility(tx: Tx, workspaceId: string, businessId: string | null, workerId: string, locationId: string | null | undefined): Promise<void> {
  if (!businessId) { return; }
  if (locationId) {
    const loc = (await tx.workspaceLocation.findFirst({ where: { id: locationId, workspaceId }, select: { businessId: true } })) as { businessId: string | null } | null;
    if (!loc) throw new BadRequestError("That location is not in this workspace.");
    if (loc.businessId !== businessId) throw new BadRequestError(loc.businessId ? "That location belongs to a different business." : "That location is not linked to this business.");
    return;
  }
  const linked = await tx.workspaceLocation.count({ where: { workspaceId, businessId } });
  if (linked === 0) return; // simple case: the business has no sites
  const w = (await tx.workspaceMembership.findFirst({ where: { workspaceId, userId: workerId, isActive: true }, select: { role: true } })) as { role: string } | null;
  if (w && (w.role === "owner" || w.role === "admin")) return;
  const scoped = await tx.membershipLocationScope.count({ where: { workspaceId, userId: workerId, location: { businessId } } });
  if (scoped === 0) throw new BadRequestError("That person is not eligible for this business.");
}

async function packageRow(workspaceId: string, taskKey: string, key: string) {
  return db.delegatedTask.findFirst({ where: { workspaceId, processExecutionTaskKey: taskKey, workPackageKey: key }, select: { id: true, status: true, assignedUserId: true, locationId: true, taskType: true, amountCents: true, dependsOnPackageKeys: true, proofRequirementId: true } }) as Promise<{ id: string; status: string; assignedUserId: string | null; locationId: string | null; taskType: string | null; amountCents: bigint | null; dependsOnPackageKeys: string[]; proofRequirementId: string | null } | null>;
}

export async function planProcessWorkBreakdown(input: WorkBreakdownInput): Promise<{ packages: Array<AssignedTask & { key: string; alreadyDelegated: boolean }>; workOrderId: string | null }> {
  const src = (await db.processExecutionTask.findFirst({ where: { workspaceId: input.workspaceId, taskKey: input.taskKey } })) as SourceRow | null;
  if (!src) throw new NotFoundError("ProcessExecutionTask", input.taskKey);
  const commitment = minorUnits(src.costEstimate);
  validatePlan(input.packages, commitment);
  const single = input.packages.length === 1 && (input.packages[0].key ?? "") === "";
  const workOrderId = single ? null : workOrderIdFor(input.workspaceId, input.taskKey);
  if (workOrderId) await db.workOrder.upsert({ where: { id: workOrderId }, create: { id: workOrderId, workspaceId: input.workspaceId, title: src.ownerVisibleSummary.slice(0, 200), createdByUserId: input.actorId, updatedAt: new Date() }, update: {} });

  const out: Array<AssignedTask & { key: string; alreadyDelegated: boolean }> = [];
  for (const p of input.packages) {
    const key = p.key ?? "";
    const amountCents = p.amountCents && p.amountCents > 0 ? p.amountCents : null;
    const taskType = p.taskType ?? "process_correction";
    const existing = await packageRow(input.workspaceId, input.taskKey, key);
    if (existing) {
      const same = existing.assignedUserId === p.assignedUserId && (existing.locationId ?? null) === (p.locationId ?? null) && existing.taskType === taskType
        && (existing.amountCents ?? null) === (amountCents === null ? null : BigInt(amountCents)) && [...existing.dependsOnPackageKeys].sort().join("|") === [...(p.dependsOn ?? [])].sort().join("|");
      if (!same) throw new BadRequestError("This work is already delegated with different details.");
      const proof = await db.proof.findFirst({ where: { taskId: existing.id, workspaceId: input.workspaceId }, orderBy: { createdAt: "desc" }, select: { id: true } });
      out.push({ taskId: existing.id, workspaceId: input.workspaceId, status: existing.status as DelegatedTaskStatus, proofRequirementId: existing.proofRequirementId, proofId: proof?.id ?? null, key, alreadyDelegated: true });
      continue;
    }
    try {
      const r = await assignDelegatedTask({
        workspaceId: input.workspaceId, actorId: input.actorId, title: (p.title ?? src.ownerVisibleSummary).slice(0, 200),
        assignedUserId: p.assignedUserId, locationId: p.locationId ?? null, taskType, amountCents,
        processExecutionTaskKey: input.taskKey, workPackageKey: key, workOrderId, dependsOnPackageKeys: p.dependsOn ?? [],
        requireProof: { proofType: p.proofType ?? ProofType.DOCUMENT, requiredFields: p.requiredFields ?? ["note"], riskLevel: amountCents ? ProofRiskLevel.MEDIUM : ProofRiskLevel.LOW },
        inTx: async (rawTx) => {
          const tx = rawTx as Tx;
          // The source is claimed and re-validated INSIDE the transaction: what is acted on is what is read here.
          const claimed = await claimProcessTaskForDelegation(tx, input.workspaceId, input.taskKey, new Date());
          if ("error" in claimed) throw new BadRequestError(claimed.error);
          if (minorUnits(claimed.costEstimate) !== commitment || claimed.businessId !== src.businessId) throw new BadRequestError("The task changed while it was being delegated; reload and retry.");
          await assertBusinessEligibility(tx, input.workspaceId, claimed.businessId, p.assignedUserId, p.locationId);
        },
      });
      out.push({ ...r, key, alreadyDelegated: false });
    } catch (e) {
      if ((e as { code?: string })?.code === "P2002") throw new BadRequestError("This work is already delegated.");
      throw e;
    }
  }
  return { packages: out, workOrderId };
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

export type FinalizeResult = CompleteTaskResult | { ok: false; reason: string; code: "INVALID_TRANSITION" | "NOT_FOUND_OR_FORBIDDEN" | "EVIDENCE_REQUIRED" };
const REALLY_COMPLETED = new Set(["COMPLETED", "OUTCOME_RECORDED", "OUTCOME_DISPUTED", "OUTCOME_VERIFIED"]);

/**
 * Close the source task from the delegated work. Requires the COMPLETE plan (amounts add up to the commitment) and EVERY
 * package approved-complete with an accepted proof; one distinct evidence item per package goes to the source task's own
 * evidence gate. Idempotent only for a source that is really completed; any other non-open state is refused.
 */
export async function finalizeDelegatedProcessTask(input: { workspaceId: string; delegatedTaskId: string; actorId: string; actorRole: string }): Promise<FinalizeResult & { alreadyCompleted?: boolean }> {
  const dt = (await db.delegatedTask.findFirst({ where: { id: input.delegatedTaskId, workspaceId: input.workspaceId }, select: { processExecutionTaskKey: true } })) as { processExecutionTaskKey: string | null } | null;
  if (!dt || !dt.processExecutionTaskKey) return { ok: false, reason: "No linked process task.", code: "NOT_FOUND_OR_FORBIDDEN" };
  const taskKey = dt.processExecutionTaskKey;
  const src = (await db.processExecutionTask.findFirst({ where: { workspaceId: input.workspaceId, taskKey }, select: { id: true, businessId: true, status: true, costEstimate: true } })) as { id: string; businessId: string | null; status: string; costEstimate: { toString(): string } | null } | null;
  if (!src) return { ok: false, reason: "No linked process task.", code: "NOT_FOUND_OR_FORBIDDEN" };
  if (REALLY_COMPLETED.has(src.status)) return { ok: true, taskId: src.id, reassessmentId: null, alreadyCompleted: true };
  if (src.status !== "IN_PROGRESS") return { ok: false, reason: `The task is ${src.status.toLowerCase()} and cannot be completed from delegated work.`, code: "INVALID_TRANSITION" };
  const pkgs = (await db.delegatedTask.findMany({ where: { workspaceId: input.workspaceId, processExecutionTaskKey: taskKey }, select: { id: true, status: true, amountCents: true } })) as Array<{ id: string; status: string; amountCents: bigint | null }>;
  const planned = pkgs.reduce((a, p) => a + Number(p.amountCents ?? BigInt(0)), 0);
  if (planned !== minorUnits(src.costEstimate)) return { ok: false, reason: "The work breakdown is incomplete.", code: "INVALID_TRANSITION" };
  if (pkgs.some((p) => p.status !== DelegatedTaskStatus.APPROVED_COMPLETE)) return { ok: false, reason: "Not all delegated work has been approved complete.", code: "INVALID_TRANSITION" };
  const refs: string[] = [];
  for (const p of pkgs) {
    const proof = (await db.proof.findFirst({ where: { taskId: p.id, workspaceId: input.workspaceId, status: ProofStatus.ACCEPTED }, orderBy: { createdAt: "desc" }, select: { id: true } })) as { id: string } | null;
    if (!proof) return { ok: false, reason: "A work package has no accepted proof.", code: "EVIDENCE_REQUIRED" };
    refs.push(`delegated-proof:${proof.id}`);
  }
  return completeProcessTask({ workspaceId: input.workspaceId, businessId: src.businessId, actorId: input.actorId, actorRole: input.actorRole, taskKey, evidenceRefs: refs, outcomeNotes: `Executed via ${pkgs.length} delegated work package(s)` });
}
