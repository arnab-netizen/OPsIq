/**
 * Engagement experiments persist across requests, are workspace/engagement scoped, and concurrent transitions apply once
 * — real PostgreSQL (throwaway DB only).
 * Run: TEST_WITH_DB=true npx vitest run src/__tests__/services/experiment/experiment-persistence.db.test.ts
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { randomUUID } from "crypto";
import { db } from "@/lib/db";
import { SHOULD_RUN_DB_TESTS } from "@/__tests__/test-helpers/db-test-gate";
import {
  createExperiment, approveExperiment, startExperiment, updateExecution, recordResult, captureLearning,
} from "@/services/experiment/experiment-lifecycle.service";
import {
  assertEngagementInWorkspace, assertExperimentLinksInEngagement, insertExperiment, listExperiments, loadExperiment, transitionExperiment,
} from "@/services/experiment/experiment.repository";
import type { ExperimentPlan } from "@/domain/experiment/experiment";

const plan: ExperimentPlan = {
  hypothesis: {
    statement: "If we implement feature X, then CSAT will improve by 15%", type: "retention_improvement",
    successCriterion: "Increase CSAT by 15%", successThreshold: 15, successMetric: "csat_score",
    failureRisk: "Could reduce CSAT", failureThreshold: -20, testDurationWeeks: 4, reviewCadenceWeeks: 1,
  },
  actionDescription: "Implement feature X to improve onboarding experience", targetAudience: "US SMB customers",
  controlGroup: "EU SMB customers", primaryMetric: "csat_score", secondaryMetrics: ["nps_score"],
  confoundingFactors: ["seasonality"], estimatedCost: 15000, estimatedEffort: "80 hours", requiredCapabilities: ["product"],
  dependencies: [], requiredApprovals: ["product_lead"], riskLevel: "medium", rigorLevel: "standard",
};

describe.skipIf(!SHOULD_RUN_DB_TESTS)("[db] engagement experiment persistence", () => {
  let ws: string, otherWs: string, eng: string, otherEng: string, actor: string;
  const mkEng = async (w: string, client: string) => {
    const id = randomUUID();
    await db.engagement.create({ data: { id, code: `X-${id.slice(0, 8)}`, title: "t", clientId: client, workspaceId: w, serviceTier: "standard", engagementMode: "advisory", healthStatus: "healthy", updatedAt: new Date() } });
    return id;
  };
  beforeEach(async () => {
    ws = randomUUID(); otherWs = randomUUID(); actor = randomUUID();
    await db.user.create({ data: { id: actor, email: `${actor}@example.com`, updatedAt: new Date() } });
    const clients: string[] = [];
    for (const w of [ws, otherWs]) {
      await db.workspace.create({ data: { id: w, name: "x", slug: `x-${w}` } });
      const c = randomUUID(); clients.push(c);
      await db.clientAccount.create({ data: { id: c, workspaceId: w, name: "c", updatedAt: new Date() } });
    }
    eng = await mkEng(ws, clients[0]); otherEng = await mkEng(otherWs, clients[1]);
  });
  afterEach(async () => {
    for (const w of [ws, otherWs]) {
      await db.engagementExperiment.deleteMany({ where: { workspaceId: w } });
      await db.auditEvent.deleteMany({ where: { workspaceId: w } });
      await db.engagement.deleteMany({ where: { workspaceId: w } });
      await db.clientAccount.deleteMany({ where: { workspaceId: w } });
      await db.workspace.deleteMany({ where: { id: w } });
    }
    await db.user.deleteMany({ where: { id: actor } });
  });

  const create = async () => {
    const e = await createExperiment(ws, eng, plan, "Persisted experiment", undefined, undefined, undefined, undefined, actor);
    await insertExperiment(e);
    return e;
  };

  it("survives across requests through the whole lifecycle, keeping execution dates as Dates", async () => {
    const e = await create();
    await transitionExperiment(ws, eng, e.id, (x) => approveExperiment(x, ws, actor));
    await transitionExperiment(ws, eng, e.id, (x) => startExperiment(x, ws, actor));
    await transitionExperiment(ws, eng, e.id, (x) => updateExecution(x, { percentComplete: 100 }, ws, actor));
    const mid = (await loadExperiment(ws, eng, e.id)).experiment;
    expect(mid.status).toBe("active");
    expect(mid.execution?.startedAt).toBeInstanceOf(Date);
    await transitionExperiment(ws, eng, e.id, (x) => recordResult(x, {
      classification: "success", successThresholdMet: true, primaryMetricValue: 87.5, primaryMetricChange: 18,
      primaryMetricTrend: "increasing", secondaryResults: {}, actualCost: 14500, roi: 290, confidenceLevel: 92, dataQuality: "high",
    }, ws, actor));
    await transitionExperiment(ws, eng, e.id, (x) => captureLearning(x, {
      keyFinding: "The new onboarding flow significantly improved user satisfaction scores.",
      implications: "Users value simplified processes over feature-rich but complex flows.", confidence: "high",
    }, ws, actor));
    const done = (await loadExperiment(ws, eng, e.id)).experiment;
    expect(done.status).toBe("archived");
    expect(done.result?.classification).toBe("success");
    expect((await listExperiments(ws, eng)).map((x) => x.id)).toEqual([e.id]);
    const events = await db.auditEvent.findMany({ where: { workspaceId: ws, entityId: e.id } });
    expect(events.length).toBeGreaterThanOrEqual(5);
  });

  it("is invisible across workspaces and engagements", async () => {
    const e = await create();
    await expect(loadExperiment(otherWs, eng, e.id)).rejects.toThrow(/not found/i);
    await expect(loadExperiment(ws, otherEng, e.id)).rejects.toThrow(/not found/i);
    await expect(transitionExperiment(otherWs, eng, e.id, (x) => approveExperiment(x, otherWs, actor))).rejects.toThrow(/not found/i);
    expect(await listExperiments(otherWs, eng)).toEqual([]);
    await expect(assertEngagementInWorkspace(ws, otherEng)).rejects.toThrow(/not found/i);
  });

  it("concurrent identical transitions apply once; losers get a conflict/status refusal and never audit", async () => {
    const e = await create();
    const results = await Promise.allSettled([1, 2, 3, 4].map(() => transitionExperiment(ws, eng, e.id, (x) => approveExperiment(x, ws, actor))));
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    for (const r of results.filter((r) => r.status === "rejected")) expect(String((r as PromiseRejectedResult).reason)).toMatch(/another request|approved|status/i);
    expect((await loadExperiment(ws, eng, e.id)).version).toBe(2)
    // A refused step (here: approving an already-approved experiment) releases its claim and changes nothing.
    await expect(transitionExperiment(ws, eng, e.id, (x) => approveExperiment(x, ws, actor))).rejects.toThrow(/status|approved/i);
    expect((await loadExperiment(ws, eng, e.id)).version).toBe(2);
    expect(await db.auditEvent.count({ where: { workspaceId: ws, entityId: e.id, eventName: "experiment.approved" } })).toBe(1);
  });

  it("linked recommendation/action must belong to the same workspace engagement (cross-tenant and unknown ids rejected)", async () => {
    const rec = await db.recommendation.create({ data: { engagementId: eng, workspaceId: ws, title: "r", priority: "high" } });
    const act = await db.action.create({ data: { id: randomUUID(), engagementId: eng, title: "a", status: "open" } });
    const foreignRec = await db.recommendation.create({ data: { engagementId: otherEng, workspaceId: otherWs, title: "r2", priority: "high" } });
    const foreignAct = await db.action.create({ data: { id: randomUUID(), engagementId: otherEng, title: "a2", status: "open" } });
    try {
      await expect(assertExperimentLinksInEngagement(ws, eng, { recommendationId: rec.id, actionId: act.id })).resolves.toBeUndefined();
      await expect(assertExperimentLinksInEngagement(ws, eng, {})).resolves.toBeUndefined();
      await expect(assertExperimentLinksInEngagement(ws, eng, { recommendationId: foreignRec.id })).rejects.toThrow(/not found/i);
      await expect(assertExperimentLinksInEngagement(ws, eng, { actionId: foreignAct.id })).rejects.toThrow(/not found/i);
      await expect(assertExperimentLinksInEngagement(ws, eng, { decisionId: randomUUID() })).rejects.toThrow(/not found/i);
    } finally {
      await db.recommendation.deleteMany({ where: { id: { in: [rec.id, foreignRec.id] } } });
      await db.action.deleteMany({ where: { id: { in: [act.id, foreignAct.id] } } });
    }
  });
});
