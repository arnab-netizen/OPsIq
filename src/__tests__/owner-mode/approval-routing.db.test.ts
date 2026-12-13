// @vitest-environment node
/** Hierarchical approval routing: supervisors decide routine requests of their reports; owner-reserved, self, sideways and inactive paths are refused. */
import { describe, it, expect } from "vitest";
import { randomUUID } from "node:crypto";
import { db } from "@/lib/db";
import { SHOULD_RUN_DB_TESTS } from "@/__tests__/test-helpers/db-test-gate";
import { resolveApproverEligibility } from "@/services/owner-mode/approval-routing.service";

describe.skipIf(!SHOULD_RUN_DB_TESTS)("[db] approval routing", () => {
  it("routes by reporting line with absence escalation, reserved domains and separation of duties", async () => {
    const [owner, top, mid, worker, peer] = [randomUUID(), randomUUID(), randomUUID(), randomUUID(), randomUUID()];
    const ws = randomUUID();
    for (const [u, n] of [[owner, "o"], [top, "t"], [mid, "m"], [worker, "w"], [peer, "p"]] as const)
      await db.user.create({ data: { id: u, email: `ar-${n}-${u}@test.local`, name: n, isActive: true, hashedPassword: "x", updatedAt: new Date() } });
    await db.workspace.create({ data: { id: ws, name: "AR", slug: `ar-${ws.slice(0, 8)}` } });
    await db.workspaceMembership.createMany({ data: [
      { userId: owner, workspaceId: ws, role: "owner" }, { userId: top, workspaceId: ws, role: "admin" },
      { userId: mid, workspaceId: ws, role: "admin", managerId: top }, { userId: worker, workspaceId: ws, role: "submitter", managerId: mid },
      { userId: peer, workspaceId: ws, role: "admin" },
    ] });
    const q = (actorId: string, actionDomain: string | null = "OPERATIONS") => resolveApproverEligibility({ workspaceId: ws, actorId, requesterId: worker, actionDomain });
    expect(await q(owner, "FINANCE")).toMatchObject({ eligible: true, basis: "owner" });
    expect(await q(mid)).toMatchObject({ eligible: true, basis: "reporting_line" });
    expect(await q(top)).toMatchObject({ eligible: true }); // skip-level
    expect(await q(peer)).toMatchObject({ eligible: false }); // sideways
    expect(await q(worker)).toMatchObject({ eligible: false }); // self
    expect(await q(mid, "FINANCE")).toMatchObject({ eligible: false }); // owner-reserved
    expect(await q(mid, null)).toMatchObject({ eligible: false });
    await db.workspaceMembership.updateMany({ where: { workspaceId: ws, userId: mid }, data: { isActive: false } }); // absence
    expect(await q(mid)).toMatchObject({ eligible: false });
    expect(await q(top)).toMatchObject({ eligible: true }); // escalates past the absent manager
    await db.workspaceMembership.updateMany({ where: { workspaceId: ws, userId: worker }, data: { managerId: null } }); // revocation of the line
    expect(await q(top)).toMatchObject({ eligible: false });
  });
});
