/** Delegated-authority setter: owner/admin only, no self-escalation, workspace-bound, audited, and read by assignment — real Postgres. */
import { describe, it, expect } from "vitest";
import { randomUUID } from "node:crypto";
import { db } from "@/lib/db";
import { SHOULD_RUN_DB_TESTS } from "@/__tests__/test-helpers/db-test-gate";
import { listMemberAuthority, setMemberAuthority } from "@/services/workspace/member-authority.service";
import { assignDelegatedTask } from "@/services/execution/task-assignment.service";

const mkUser = (id: string) => db.user.create({ data: { id, email: `ma-${id}@test.local`, name: "A", isActive: true, hashedPassword: "x", updatedAt: new Date() } });
const mkWs = async () => { const id = randomUUID(); await db.workspace.create({ data: { id, name: "MA", slug: `ma-${id.slice(0, 8)}` } }); return id; };

describe.skipIf(!SHOULD_RUN_DB_TESTS)("[db] member delegated authority", () => {
  it("owner sets limits that assignment then enforces; others, self and cross-workspace are refused; change is audited", async () => {
    const [ws, other] = [await mkWs(), await mkWs()];
    const [owner, member, peer, stranger] = Array.from({ length: 4 }, () => randomUUID());
    for (const u of [owner, member, peer, stranger]) await mkUser(u);
    await db.workspaceMembership.createMany({ data: [
      { userId: owner, workspaceId: ws, role: "owner" }, { userId: member, workspaceId: ws, role: "submitter" },
      { userId: peer, workspaceId: ws, role: "submitter" }, { userId: stranger, workspaceId: other, role: "submitter" },
    ] });
    await expect(setMemberAuthority(ws, owner, member, { allowedTaskTypes: ["inventory", "inventory"], maxAmountCents: 1000 })).resolves.toEqual({ allowedTaskTypes: ["inventory"], maxAmountCents: 1000 });
    await expect(assignDelegatedTask({ workspaceId: ws, actorId: owner, title: "t", assignedUserId: member, taskType: "inventory", amountCents: 1001 })).rejects.toThrow("amount is outside");
    await expect(assignDelegatedTask({ workspaceId: ws, actorId: owner, title: "t", assignedUserId: member, taskType: "inventory", amountCents: 1000 })).resolves.toBeTruthy();
    await expect(setMemberAuthority(ws, peer, member, { allowedTaskTypes: [], maxAmountCents: null })).rejects.toThrow();
    await expect(setMemberAuthority(ws, owner, owner, { allowedTaskTypes: [], maxAmountCents: null })).rejects.toThrow("your own");
    await expect(setMemberAuthority(ws, owner, stranger, { allowedTaskTypes: [], maxAmountCents: null })).rejects.toThrow("not an active member");
    await expect(setMemberAuthority(ws, owner, member, { allowedTaskTypes: [""], maxAmountCents: -1 })).rejects.toThrow();
    const row = await db.workspaceMembership.findFirst({ where: { workspaceId: ws, userId: member }, select: { allowedTaskTypes: true, authorityLimits: true } });
    expect(row).toEqual({ allowedTaskTypes: ["inventory"], authorityLimits: { maxAmountCents: 1000 } });
    expect(await db.auditEvent.count({ where: { workspaceId: ws, eventName: "workspace.member_authority_changed" } })).toBe(1);
    const listed = await listMemberAuthority(ws, owner);
    expect(listed.map((x) => x.userId).sort()).toEqual([owner, member, peer].sort());
    expect(listed.find((x) => x.userId === member)).toMatchObject({ allowedTaskTypes: ["inventory"], maxAmountCents: 1000 });
    await expect(listMemberAuthority(ws, peer)).rejects.toThrow();
    await setMemberAuthority(ws, owner, member, { allowedTaskTypes: [], maxAmountCents: null });
    expect((await db.workspaceMembership.findFirst({ where: { workspaceId: ws, userId: member }, select: { authorityLimits: true } }))?.authorityLimits).toBeNull();
  });
});
