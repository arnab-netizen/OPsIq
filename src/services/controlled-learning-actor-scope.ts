/**
 * Per-actor business eligibility for Learning Governance records.
 *
 * Reuses the canonical mechanism (assertBusinessEligibility: owner/admin, an explicit MembershipBusinessScope, or an
 * active site scope) instead of a second authorization engine. Workspace isolation already holds everywhere; this adds
 * the same-workspace, different-business dimension for actors who are not owner/admin.
 *
 * An out-of-scope actor gets exactly the answer for a record that does not exist, so a candidate id is never an
 * existence oracle. Lists are filtered, not refused.
 */
import { NotFoundError, BadRequestError } from "@/infra/errors";
import { assertBusinessEligibility } from "@/services/execution/process-task-delegation.service";

interface CandidateReader {
  controlledLearningCandidate: {
    findFirst(args: unknown): Promise<{ businessId: string } | null>;
    findMany(args: unknown): Promise<Array<{ id: string; businessId: string }>>;
  };
}

type EligibilityDb = Parameters<typeof assertBusinessEligibility>[0];

async function eligible(db: unknown, workspaceId: string, businessId: string, actorId: string): Promise<boolean> {
  try {
    await assertBusinessEligibility(db as EligibilityDb, workspaceId, businessId, actorId, null);
    return true;
  } catch (e) {
    if (e instanceof BadRequestError) return false;
    throw e;
  }
}

/** The actor may act within this business (create, or a selected-business read). Out of scope reads as "no such business". */
export async function assertActorMayAccessBusiness(db: unknown, workspaceId: string, actorId: string, businessId: string): Promise<void> {
  if (!(await eligible(db, workspaceId, businessId, actorId))) throw new NotFoundError("Business", businessId);
}

/** The actor may access this candidate's business. A missing candidate and an out-of-scope one are indistinguishable. */
export async function assertActorMayAccessCandidate(db: unknown, workspaceId: string, actorId: string, candidateId: string): Promise<void> {
  const row = await (db as CandidateReader).controlledLearningCandidate.findFirst({ where: { id: candidateId, workspaceId }, select: { businessId: true } });
  if (!row || !(await eligible(db, workspaceId, row.businessId, actorId))) throw new NotFoundError("LearningCandidate", candidateId);
}

/** Keep only the candidate rows whose business the actor may access. */
export async function filterCandidatesToActorScope<T extends { businessId: string }>(db: unknown, workspaceId: string, actorId: string, rows: T[]): Promise<T[]> {
  const verdict = new Map<string, boolean>();
  for (const businessId of new Set(rows.map((r) => r.businessId))) verdict.set(businessId, await eligible(db, workspaceId, businessId, actorId));
  return rows.filter((r) => verdict.get(r.businessId) === true);
}

/** Keep only rows (reviews, rollbacks, admissions, rejections) whose candidate belongs to a business the actor may access. */
export async function filterByCandidateToActorScope<T extends { candidateId: string }>(db: unknown, workspaceId: string, actorId: string, rows: T[]): Promise<T[]> {
  if (rows.length === 0) return rows;
  const ids = [...new Set(rows.map((r) => r.candidateId))];
  const cands = await (db as CandidateReader).controlledLearningCandidate.findMany({ where: { workspaceId, id: { in: ids } }, select: { id: true, businessId: true } });
  const allowed = new Set((await filterCandidatesToActorScope(db, workspaceId, actorId, cands)).map((c) => c.id));
  return rows.filter((r) => allowed.has(r.candidateId));
}
