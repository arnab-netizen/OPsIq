/**
 * Persistence for engagement experiments (EngagementExperiment). Every read and write is scoped by workspace AND
 * engagement. Transitions use an optimistic `version` check so concurrent submissions cannot both apply; a second
 * identical transition is then refused by the lifecycle service's status guard.
 */
import { db } from "@/lib/db";
import { ConflictError, NotFoundError } from "@/infra/errors";
import type { Experiment } from "@/domain/experiment/experiment";

type Row = {
  id: string; workspaceId: string; engagementId: string; status: string; name: string; document: unknown;
  linkedDecisionId: string | null; linkedActionId: string | null; linkedRecommendationId: string | null;
  createdBy: string; version: number; createdAt: Date; updatedAt: Date;
};
export type StoredExperiment = { experiment: Experiment; version: number };

const DATE_KEYS = ["startedAt", "targetEndDate", "actualEndDate"] as const;

/** The JSON document holds plan/execution/result/learning; dates inside execution are revived from ISO strings. */
function toDocument(e: Experiment): Record<string, unknown> {
  return JSON.parse(JSON.stringify({ description: e.description, plan: e.plan, execution: e.execution, result: e.result, learning: e.learning }));
}
function fromRow(r: Row): StoredExperiment {
  const doc = (r.document ?? {}) as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
  if (doc.execution) for (const k of DATE_KEYS) if (doc.execution[k]) doc.execution[k] = new Date(doc.execution[k]);
  return {
    version: r.version,
    experiment: {
      id: r.id, workspaceId: r.workspaceId, engagementId: r.engagementId, status: r.status as Experiment["status"],
      name: r.name, createdBy: r.createdBy, createdAt: r.createdAt, updatedAt: r.updatedAt,
      description: doc.description ?? undefined, plan: doc.plan, execution: doc.execution ?? undefined,
      result: doc.result ?? undefined, learning: doc.learning ?? undefined,
      linkedDecisionId: r.linkedDecisionId ?? undefined, linkedActionId: r.linkedActionId ?? undefined,
      linkedRecommendationId: r.linkedRecommendationId ?? undefined,
    },
  };
}

/** The engagement must exist in the caller's workspace (checked before any audit or write). */
export async function assertEngagementInWorkspace(workspaceId: string, engagementId: string): Promise<void> {
  const engagement = await db.engagement.findFirst({ where: { id: engagementId, workspaceId }, select: { id: true } });
  if (!engagement) throw new NotFoundError("Engagement", engagementId);
}

/**
 * Linked decision / action / recommendation must belong to this workspace's engagement. Ids are only
 * UUID-shaped in the request schema, so without this an experiment could point at another tenant's record.
 */
export async function assertExperimentLinksInEngagement(
  workspaceId: string,
  engagementId: string,
  links: { decisionId?: string; actionId?: string; recommendationId?: string },
): Promise<void> {
  if (links.decisionId) {
    const d = await db.decisionSnapshot.findFirst({ where: { id: links.decisionId, engagementId, engagement: { workspaceId } }, select: { id: true } });
    if (!d) throw new NotFoundError("Decision", links.decisionId);
  }
  if (links.actionId) {
    const a = await db.action.findFirst({ where: { id: links.actionId, engagementId, engagement: { workspaceId } }, select: { id: true } });
    if (!a) throw new NotFoundError("Action", links.actionId);
  }
  if (links.recommendationId) {
    const r = await db.recommendation.findFirst({ where: { id: links.recommendationId, engagementId, workspaceId }, select: { id: true } });
    if (!r) throw new NotFoundError("Recommendation", links.recommendationId);
  }
}

export async function insertExperiment(e: Experiment): Promise<void> {
  await db.engagementExperiment.create({
    data: {
      id: e.id, workspaceId: e.workspaceId, engagementId: e.engagementId, status: e.status, name: e.name,
      document: toDocument(e) as never, linkedDecisionId: e.linkedDecisionId ?? null, linkedActionId: e.linkedActionId ?? null,
      linkedRecommendationId: e.linkedRecommendationId ?? null, createdBy: e.createdBy,
    },
  });
}

export async function loadExperiment(workspaceId: string, engagementId: string, id: string): Promise<StoredExperiment> {
  const row = await db.engagementExperiment.findFirst({ where: { id, workspaceId, engagementId } });
  if (!row) throw new NotFoundError("Experiment", id);
  return fromRow(row as Row);
}

export async function listExperiments(workspaceId: string, engagementId: string): Promise<Experiment[]> {
  const rows = await db.engagementExperiment.findMany({ where: { workspaceId, engagementId }, orderBy: { createdAt: "desc" } });
  return (rows as Row[]).map((r) => fromRow(r).experiment);
}

/**
 * Claim the experiment at `expectedVersion` (bumping it) before any side effect. Exactly one concurrent request wins the
 * claim; the others get a ConflictError without auditing or writing. No DB transaction is held across the lifecycle
 * step, which audits on its own connection.
 */
async function claim(workspaceId: string, engagementId: string, id: string, expectedVersion: number): Promise<void> {
  const res = await db.engagementExperiment.updateMany({
    where: { id, workspaceId, engagementId, version: expectedVersion },
    data: { version: expectedVersion + 1 },
  });
  if (res.count !== 1) throw new ConflictError("Experiment was changed by another request; reload and retry", { experimentId: id });
}

/** Load → claim → apply a lifecycle transition → persist. A failed step releases the claim. */
export async function transitionExperiment(
  workspaceId: string, engagementId: string, id: string, apply: (e: Experiment) => Promise<Experiment>,
): Promise<Experiment> {
  const { experiment, version } = await loadExperiment(workspaceId, engagementId, id);
  await claim(workspaceId, engagementId, id, version);
  const where = { id, workspaceId, engagementId, version: version + 1 };
  try {
    const next = await apply(experiment);
    const res = await db.engagementExperiment.updateMany({
      where,
      data: {
        status: next.status, name: next.name, document: toDocument(next) as never,
        linkedDecisionId: next.linkedDecisionId ?? null, linkedActionId: next.linkedActionId ?? null,
        linkedRecommendationId: next.linkedRecommendationId ?? null,
      },
    });
    if (res.count !== 1) throw new ConflictError("Experiment claim was lost", { experimentId: id });
  } catch (err) {
    await db.engagementExperiment.updateMany({ where, data: { version } }).catch(() => undefined);
    throw err;
  }
  return (await loadExperiment(workspaceId, engagementId, id)).experiment;
}
