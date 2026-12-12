/** Delegated work reaches only an active, non-suspended member of the same workspace — real service, real Postgres. */
import { describe, it, expect } from "vitest";
import { randomUUID } from "node:crypto";
import { db } from "@/lib/db";
import { SHOULD_RUN_DB_TESTS } from "@/__tests__/test-helpers/db-test-gate";
import { assignDelegatedTask } from "@/services/execution/task-assignment.service";

const mkUser = (id: string) => db.user.create({ data: { id, email: `as-${id}@test.local`, name: "A", isActive: true, hashedPassword: "x", updatedAt: new Date() } });
const mkWs = async () => { const id = randomUUID(); await db.workspace.create({ data: { id, name: "AS", slug: `as-${id.slice(0, 8)}` } }); return id; };

describe.skipIf(!SHOULD_RUN_DB_TESTS)("[db] task assignee must be an active member of the workspace", () => {
  it("accepts an active member; refuses other-workspace, non-member, suspended and offboarded users with one message", async () => {
    const [ws, other] = [await mkWs(), await mkWs()];
    const [actor, ok, outsider, stranger, suspended, offboarded] = Array.from({ length: 6 }, () => randomUUID());
    for (const u of [actor, ok, outsider, stranger, suspended, offboarded]) await mkUser(u);
    await db.workspaceMembership.createMany({ data: [
      { userId: actor, workspaceId: ws, role: "owner" }, { userId: ok, workspaceId: ws, role: "submitter" },
      { userId: outsider, workspaceId: other, role: "submitter" },
      { userId: suspended, workspaceId: ws, role: "submitter", suspendedAt: new Date() },
      { userId: offboarded, workspaceId: ws, role: "submitter", isActive: false, offboardedAt: new Date() },
    ] });
    const assign = (assignedUserId: string) => assignDelegatedTask({ workspaceId: ws, actorId: actor, title: "t", assignedUserId });
    await expect(assign(ok)).resolves.toMatchObject({ workspaceId: ws });
    const msgs = new Set<string>();
    for (const u of [outsider, stranger, suspended, offboarded]) {
      await assign(u).catch((e: Error) => msgs.add(e.message));
    }
    expect([...msgs]).toEqual(["That person cannot be assigned work in this workspace."]);
    expect(await db.delegatedTask.count({ where: { workspaceId: ws } })).toBe(1);
  });
  it("enforces allowedTaskTypes and authorityLimits for non-admin assignees; owners/admins and unrestricted members pass", async () => {
    const ws = await mkWs();
    const [actor, typed, capped, open, admin] = Array.from({ length: 5 }, () => randomUUID());
    for (const u of [actor, typed, capped, open, admin]) await mkUser(u);
    await db.workspaceMembership.createMany({ data: [
      { userId: actor, workspaceId: ws, role: "owner" },
      { userId: typed, workspaceId: ws, role: "submitter", allowedTaskTypes: ["inventory"] },
      { userId: capped, workspaceId: ws, role: "submitter", authorityLimits: { maxAmountCents: 5000 } },
      { userId: open, workspaceId: ws, role: "submitter" },
      { userId: admin, workspaceId: ws, role: "admin", allowedTaskTypes: ["inventory"] },
    ] });
    const assign = (assignedUserId: string, taskType?: string, amountCents?: number) => assignDelegatedTask({ workspaceId: ws, actorId: actor, title: "t", assignedUserId, taskType, amountCents });
    await expect(assign(typed, "inventory")).resolves.toBeTruthy();
    await expect(assign(typed, "purchasing")).rejects.toThrow("task type is outside");
    await expect(assign(typed)).rejects.toThrow("task type is outside");
    await expect(assign(capped, undefined, 5000)).resolves.toBeTruthy();
    await expect(assign(capped, undefined, 5001)).rejects.toThrow("amount is outside");
    await expect(assign(capped)).rejects.toThrow("amount is outside");
    await expect(assign(open, "anything", 999999)).resolves.toBeTruthy();
    await expect(assign(admin, "purchasing", 999999)).resolves.toBeTruthy();
    expect(await db.delegatedTask.count({ where: { workspaceId: ws } })).toBe(4);
    expect(await db.delegatedTask.count({ where: { workspaceId: ws, taskType: "inventory", assignedUserId: typed } })).toBe(1);
  });
});
