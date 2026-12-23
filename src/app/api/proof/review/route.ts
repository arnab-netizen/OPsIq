import { withCanonicalEnforcement } from "@/lib/canonical-route-enforcement";
import { canonicalJson } from "@/lib/canonical-json-response";
import { proofReviewHandler } from "@/services/routes/guided-execution-handlers";
import { requirePermission } from "@/services/workspace/guided-execution-permissions.service";
import { GuidedExecutionPermission } from "@/domain/workspace/guided-execution-permissions";
import { CAPABILITIES } from "@/domain/constants/capabilities";
import { ProofStatus } from "@/domain/execution/proof";
import { TaskActorRole } from "@/domain/execution/delegated-task";
import { db } from "@/lib/db";
import { BadRequestError, NotFoundError } from "@/infra/errors";
import { reviewerMayReviewBusiness, businessOfDelegatedTasks } from "@/services/execution/reviewer-scope";

/**
 * GET  /api/proof/review — the independent verifier's queue: proofs awaiting review in this workspace, never the caller's own.
 * POST /api/proof/review — a verifier reviews one proof.
 * Both need EVIDENCE_VALIDATE (derived only from an owner-granted proof-review permission) AND that permission itself.
 *
 * The proof, its current status, its task and the reviewer's authority are server-derived; the client supplies only the proof id,
 * the outcome and a reason. Separation of duties (submitter != reviewer) is enforced in the review transaction.
 */
const QUEUE_STATUSES = [ProofStatus.SUBMITTED, ProofStatus.AI_PRECHECK_PASSED, ProofStatus.AI_PRECHECK_FAILED, ProofStatus.NEEDS_HUMAN_REVIEW];
const REVIEW_TARGETS: readonly string[] = [ProofStatus.ACCEPTED, ProofStatus.REJECTED, ProofStatus.RESUBMISSION_REQUIRED];

export const GET = withCanonicalEnforcement(async (ctx) => {
  const actorId = ctx.verifiedSessionSnapshot.actorId;
  const workspaceId = ctx.verifiedWorkspaceId;
  await requirePermission(workspaceId, actorId, GuidedExecutionPermission.PROOF_REVIEW_LOW_RISK);
  // Page through the queue until 200 proofs inside the reviewer's business scope are found (a restricted reviewer must not be
  // starved by another business's older proofs, and must never see them).
  const eligibility = new Map<string, boolean>();
  const mayReview = async (businessId: string | null): Promise<boolean> => {
    const k = businessId ?? "";
    if (!eligibility.has(k)) eligibility.set(k, await reviewerMayReviewBusiness(workspaceId, actorId, businessId));
    return eligibility.get(k) as boolean;
  };
  type QueueRow = { id: string; taskId: string | null; status: string; proofType: string; submittedAt: Date | null; submittedByUserId: string | null };
  const proofs: QueueRow[] = [];
  for (let page = 0; page < 20 && proofs.length < 200; page++) {
    const batch: QueueRow[] = await db.proof.findMany({
      where: { workspaceId, status: { in: QUEUE_STATUSES }, NOT: { submittedByUserId: actorId } },
      orderBy: [{ submittedAt: "asc" }, { id: "asc" }],
      skip: page * 200,
      take: 200,
      select: { id: true, taskId: true, status: true, proofType: true, submittedAt: true, submittedByUserId: true },
    });
    const businesses = await businessOfDelegatedTasks(workspaceId, [...new Set(batch.map((p) => p.taskId).filter((t): t is string => !!t))]);
    for (const p of batch) {
      if (proofs.length >= 200) break;
      if (p.taskId && (await mayReview(businesses.get(p.taskId) ?? null))) proofs.push(p);
    }
    if (batch.length < 200) break;
  }
  const taskIds = [...new Set(proofs.map((p: { taskId: string | null }) => p.taskId).filter((t: string | null): t is string => !!t))];
  const tasks = taskIds.length ? await db.delegatedTask.findMany({ where: { workspaceId, id: { in: taskIds } }, select: { id: true, title: true } }) : [];
  const titles = new Map<string, string>(tasks.map((t: { id: string; title: string }) => [t.id, t.title]));
  return canonicalJson({ proofs: proofs.map((p: { id: string; taskId: string | null; status: string; proofType: string; submittedAt: Date | null }) => ({ id: p.id, taskId: p.taskId, taskTitle: (p.taskId && titles.get(p.taskId)) || null, status: p.status, proofType: p.proofType, submittedAt: p.submittedAt ? p.submittedAt.toISOString() : null })) }, { status: 200 });
}, { requireCommercial: "governed_execution", requireWorkspace: true, requireCapabilities: [CAPABILITIES.EVIDENCE_VALIDATE] });

export const POST = withCanonicalEnforcement(async (ctx) => {
  const actorId = ctx.verifiedSessionSnapshot.actorId;
  const workspaceId = ctx.verifiedWorkspaceId;
  const body = ctx.request ? await ctx.request.json() : {};
  const cmd = body.command ?? body;
  const proofId = typeof cmd.proofId === "string" ? cmd.proofId : "";
  const to = typeof cmd.to === "string" ? cmd.to : "";
  if (!proofId || !REVIEW_TARGETS.includes(to)) throw new BadRequestError("A proof id and an outcome (ACCEPTED, REJECTED or RESUBMISSION_REQUIRED) are required.");
  const proof = await db.proof.findFirst({ where: { id: proofId, workspaceId }, select: { id: true, taskId: true, status: true } });
  if (!proof || !proof.taskId) throw new NotFoundError("Proof", proofId);
  const business = (await businessOfDelegatedTasks(workspaceId, [proof.taskId])).get(proof.taskId) ?? null;
  if (!(await reviewerMayReviewBusiness(workspaceId, actorId, business))) throw new NotFoundError("Proof", proofId);
  return proofReviewHandler({
    workspaceId,
    actorId,
    requiredPermission: GuidedExecutionPermission.PROOF_REVIEW_LOW_RISK,
    command: {
      proofId: proof.id, taskId: proof.taskId, workspaceId, actorId,
      fromStatus: proof.status as ProofStatus, to: to as ProofStatus,
      actor: { role: TaskActorRole.MANAGER, isAssignee: false, canReviewProof: true },
      reason: typeof cmd.reason === "string" ? cmd.reason : undefined,
    },
  });
}, { requireCommercial: "governed_execution", requireWorkspace: true, requireCapabilities: [CAPABILITIES.EVIDENCE_VALIDATE] });
