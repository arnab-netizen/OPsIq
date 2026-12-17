// @vitest-environment node
/** Recorded training is visible per workspace; completion needs proof, is workspace-scoped, and surfaces the recheck. */
import { describe, it, expect } from "vitest";
import { randomUUID } from "node:crypto";
import { db } from "@/lib/db";
import { SHOULD_RUN_DB_TESTS } from "@/__tests__/test-helpers/db-test-gate";
import { recordObservedTrainingNeed, completeTraining, listTraining, markSkillProven } from "@/services/owner-mode/staff-training.service";

describe.skipIf(!SHOULD_RUN_DB_TESTS)("[db] staff training list", () => {
  it("lists per workspace, completes with proof, cross-tenant completion refused, recheck due surfaces", async () => {
    const [u, a, b] = [randomUUID(), randomUUID(), randomUUID()];
    await db.user.create({ data: { id: u, email: `st-${u}@test.local`, name: "o", isActive: true, hashedPassword: "x", updatedAt: new Date() } });
    for (const [id, n] of [[a, "a"], [b, "b"]] as const) await db.workspace.create({ data: { id, name: `ST${n}`, slug: `st-${n}-${id.slice(0, 8)}` } });
    const id = await recordObservedTrainingNeed({ workspaceId: a, actorId: u, staffRef: "emp-1", evidence: [{ code: "repeated_error", occurrences: 3 }], processAffected: "closing", metric: "rejections", expectedImprovement: "fewer" } as never);
    await markSkillProven({ workspaceId: a, staffRef: "emp-1", skill: "till" });
    expect((await listTraining(a)).recommendations).toHaveLength(1);
    expect(await listTraining(b)).toEqual({ recommendations: [], skills: [] });
    await expect(completeTraining(id, { workspaceId: b, actorId: u, proofOfCompletion: "x", recheckDate: new Date() })).rejects.toThrow();
    await completeTraining(id, { workspaceId: a, actorId: u, proofOfCompletion: "signed off", recheckDate: new Date(Date.now() - 1000) });
    const l = await listTraining(a);
    expect(l.recommendations[0]).toMatchObject({ status: "completed", recheckDue: true });
    expect(l.skills[0]).toMatchObject({ skill: "till", proven: true });
  });
});
