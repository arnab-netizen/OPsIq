/**
 * BusinessConditionProfile state change + audit evidence are atomic — real PostgreSQL.
 * Run: TEST_WITH_DB=true npx vitest run src/__tests__/services/business-condition/business-condition-profile-atomic.db.test.ts
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { randomUUID } from "crypto";
import { db } from "@/lib/db";
import {
  createBusinessConditionProfile,
  updateBusinessConditionProfile,
  createUnassessedBusinessConditionProfile,
} from "@/services/business-condition/business-condition-profile.service";
import type { BusinessConditionProfileAssessment } from "@/domain/business-facts/business-condition-profile";

const assessment = (score: number): BusinessConditionProfileAssessment => ({
  condition_score: score,
  health_scores: { owner_health_score: 70, team_health_score: 60, customer_health_score: 65, financial_health_score: 60 },
  condition_status: "stable",
  risk_factors: [],
  strengths: [],
  urgency_level: "medium",
  hardening_pressure: "normal",
} as BusinessConditionProfileAssessment);

describe("business condition profile atomic audit [db]", () => {
  let ws: string, eng: string, actor: string;
  beforeEach(async () => {
    ws = randomUUID(); eng = randomUUID(); actor = randomUUID();
    const client = randomUUID();
    await db.workspace.create({ data: { id: ws, name: "bcp", slug: `bcp-${ws}` } });
    await db.user.create({ data: { id: actor, email: `${actor}@example.com`, updatedAt: new Date() } });
    await db.clientAccount.create({ data: { id: client, workspaceId: ws, name: "c", updatedAt: new Date() } });
    await db.engagement.create({ data: { id: eng, code: `B-${eng.slice(0, 8)}`, title: "t", clientId: client, workspaceId: ws, serviceTier: "standard", engagementMode: "advisory", healthStatus: "healthy", updatedAt: new Date() } });
  });
  afterEach(async () => {
    await db.businessConditionProfile.deleteMany({ where: { workspaceId: ws } });
    await db.auditEvent.deleteMany({ where: { workspaceId: ws } });
    await db.engagement.deleteMany({ where: { workspaceId: ws } });
    await db.clientAccount.deleteMany({ where: { workspaceId: ws } });
    await db.workspace.deleteMany({ where: { id: ws } });
    await db.user.deleteMany({ where: { id: actor } });
  });

  it("create + update write the profile and chained audit events together", async () => {
    const p1 = await createBusinessConditionProfile(db as never, { engagement_id: eng, workspace_id: ws, assessment: assessment(60) }, actor);
    const p2 = await updateBusinessConditionProfile(
      db as never,
      { profile_id: p1.id, workspace_id: ws, assessment: assessment(40), transition: { changed: true, previous_status: "stable", new_status: "stable", requires_adaptive_reevaluation: true, transition_reason: "score drop" } as never },
      actor,
    );
    expect(p2.version).toBe(2);
    const events = await db.auditEvent.findMany({ where: { workspaceId: ws }, orderBy: { occurredAt: "asc" } });
    expect(events.map((e: { eventName: string }) => e.eventName)).toEqual(["BUSINESS_CONDITION_PROFILE_CREATED", "BUSINESS_CONDITION_PROFILE_TRANSITIONED"]);
    expect(events[0].previousHash).toBeNull();
    expect(events[1].previousHash).toMatch(/^[0-9a-f]{64}$/);
    const current = await db.businessConditionProfile.findMany({ where: { engagementId: eng, isCurrent: true } });
    expect(current.map((c: { id: string }) => c.id)).toEqual([p2.id]);
  });

  it("an audit failure rolls the state change back (no profile, previous current flag restored)", async () => {
    const p1 = await createBusinessConditionProfile(db as never, { engagement_id: eng, workspace_id: ws, assessment: assessment(60) }, actor);
    // A non-UUID actor id makes the audit insert fail inside the transaction.
    await expect(createBusinessConditionProfile(db as never, { engagement_id: eng, workspace_id: ws, assessment: assessment(30) }, "not-a-uuid")).rejects.toBeDefined();
    const all = await db.businessConditionProfile.findMany({ where: { engagementId: eng } });
    expect(all).toHaveLength(1);
    expect(all[0].id).toBe(p1.id);
    expect(all[0].isCurrent).toBe(true);
    await expect(updateBusinessConditionProfile(db as never, { profile_id: p1.id, workspace_id: ws, assessment: assessment(20), transition: { changed: true, previous_status: "stable", new_status: "stable", requires_adaptive_reevaluation: true, transition_reason: "x" } as never }, "not-a-uuid")).rejects.toBeDefined();
    const after = await db.businessConditionProfile.findMany({ where: { engagementId: eng } });
    expect(after).toHaveLength(1);
    expect(after[0].isCurrent).toBe(true);
  });

  it("the unassessed placeholder is atomic with its audit event too", async () => {
    await createUnassessedBusinessConditionProfile(db as never, { engagement_id: eng, workspace_id: ws }, actor);
    expect(await db.auditEvent.count({ where: { workspaceId: ws, eventName: "BUSINESS_CONDITION_PROFILE_CREATED" } })).toBe(1);
    await expect(createUnassessedBusinessConditionProfile(db as never, { engagement_id: eng, workspace_id: ws }, "not-a-uuid")).rejects.toBeDefined();
    expect(await db.businessConditionProfile.count({ where: { engagementId: eng } })).toBe(1);
  });
});
