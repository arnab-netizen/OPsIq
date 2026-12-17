/** Delegated work reaches only an active, non-suspended member of the same workspace — real service, real Postgres. */
import { describe, it, expect } from "vitest";
import { randomUUID } from "node:crypto";
import { db } from "@/lib/db";
import { SHOULD_RUN_DB_TESTS } from "@/__tests__/test-helpers/db-test-gate";
import { assignDelegatedTask, reassignDelegatedTask } from "@/services/execution/task-assignment.service";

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
    await expect(assign(capped)).resolves.toBeTruthy(); // no declared amount = no money; a cap bounds money only
    // No cap configured: ordinary work is fine, but money is never implied authority for a non-admin member.
    await expect(assign(open, "anything")).resolves.toBeTruthy();
    await expect(assign(open, "anything", 1)).rejects.toThrow("amount is outside");
    await expect(assign(open, "anything", 0)).resolves.toBeTruthy();
    // An uncapped admin skips the type list but is never implied financial authority.
    await expect(assign(admin, "purchasing")).resolves.toBeTruthy();
    await expect(assign(admin, "purchasing", 999999)).rejects.toThrow("amount is outside");
    expect(await db.delegatedTask.count({ where: { workspaceId: ws } })).toBe(6);
    expect(await db.delegatedTask.count({ where: { workspaceId: ws, taskType: "inventory", assignedUserId: typed } })).toBe(1);
  });

  it("stores the API maximum amount (1e11 cents) exactly and an admin's configured cap still binds", async () => {
    const ws = await mkWs();
    const [actor, admin] = [randomUUID(), randomUUID()];
    for (const u of [actor, admin]) await mkUser(u);
    await db.workspaceMembership.createMany({ data: [{ userId: actor, workspaceId: ws, role: "owner" }, { userId: admin, workspaceId: ws, role: "admin", authorityLimits: { maxAmountCents: 100_000_000_000 } }] });
    const MAX = 100_000_000_000;
    const t = await assignDelegatedTask({ workspaceId: ws, actorId: actor, title: "big", assignedUserId: admin, amountCents: MAX });
    expect((await db.delegatedTask.findUnique({ where: { id: t.taskId } }))!.amountCents).toBe(BigInt(MAX));
    await expect(assignDelegatedTask({ workspaceId: ws, actorId: actor, title: "over", assignedUserId: admin, amountCents: MAX + 1 })).rejects.toThrow("amount is outside");
  });
  it("the ASSIGNER is bound by their own authority: a capped or uncapped non-owner cannot delegate more than they hold", async () => {
    const ws = await mkWs();
    const [owner, mgr, uncapped, worker] = Array.from({ length: 4 }, () => randomUUID());
    for (const u of [owner, mgr, uncapped, worker]) await mkUser(u);
    await db.workspaceMembership.createMany({ data: [
      { userId: owner, workspaceId: ws, role: "owner" },
      { userId: mgr, workspaceId: ws, role: "admin", authorityLimits: { maxAmountCents: 2000 } },
      { userId: uncapped, workspaceId: ws, role: "admin" },
      { userId: worker, workspaceId: ws, role: "submitter", authorityLimits: { maxAmountCents: 100000 } },
    ] });
    const as = (actorId: string, amountCents?: number) => assignDelegatedTask({ workspaceId: ws, actorId, title: "t", assignedUserId: worker, amountCents });
    await expect(as(mgr, 2000)).resolves.toBeTruthy();
    await expect(as(mgr, 2001)).rejects.toThrow("amount is outside");
    await expect(as(uncapped, 1)).rejects.toThrow("amount is outside");
    await expect(as(owner, 90000)).resolves.toBeTruthy();
  });
  it("a failing TASK_ASSIGNED audit rolls the whole task (and proof wiring) back", async () => {
    const ws = await mkWs();
    const actor = randomUUID();
    await mkUser(actor);
    await db.workspaceMembership.create({ data: { userId: actor, workspaceId: ws, role: "owner" } });
    const deps = { db: db as never, uuid: () => randomUUID(), now: () => new Date(), emit: async () => { throw new Error("audit down"); } };
    await expect(assignDelegatedTask({ workspaceId: ws, actorId: actor, title: "t", requireProof: { proofType: "PHOTO" as never } }, deps)).rejects.toThrow("audit down");
    expect(await db.delegatedTask.count({ where: { workspaceId: ws } })).toBe(0);
    expect(await db.proofRequirement.count({ where: { workspaceId: ws } })).toBe(0);
  });
});

describe.skipIf(!SHOULD_RUN_DB_TESTS)("[db] reassignment keeps the authority contract", () => {
  it("moves only unstarted work to an authorised person; audits; refuses started work, wrong authority, same person and stale state", async () => {
    const ws = await mkWs();
    const [owner, sup, w1, w2, w3] = Array.from({ length: 5 }, () => randomUUID());
    for (const u of [owner, sup, w1, w2, w3]) await mkUser(u);
    await db.workspaceMembership.createMany({ data: [
      { userId: owner, workspaceId: ws, role: "owner" }, { userId: sup, workspaceId: ws, role: "admin", authorityLimits: { maxAmountCents: 10000 } },
      { userId: w1, workspaceId: ws, role: "submitter", authorityLimits: { maxAmountCents: 10000 } },
      { userId: w2, workspaceId: ws, role: "submitter", authorityLimits: { maxAmountCents: 10000 } },
      { userId: w3, workspaceId: ws, role: "submitter", authorityLimits: { maxAmountCents: 100 } },
    ] });
    const t = await assignDelegatedTask({ workspaceId: ws, actorId: sup, title: "t", assignedUserId: w1, amountCents: 5000 });
    await expect(reassignDelegatedTask({ workspaceId: ws, actorId: sup, taskId: t.taskId, newAssigneeId: w3, reason: "cover" })).rejects.toThrow("amount is outside");
    await expect(reassignDelegatedTask({ workspaceId: ws, actorId: sup, taskId: t.taskId, newAssigneeId: w1, reason: "cover" })).rejects.toThrow("already has");
    await expect(reassignDelegatedTask({ workspaceId: ws, actorId: sup, taskId: t.taskId, newAssigneeId: w2, reason: " " })).rejects.toThrow("reason");
    await expect(reassignDelegatedTask({ workspaceId: randomUUID(), actorId: sup, taskId: t.taskId, newAssigneeId: w2, reason: "x" })).rejects.toThrow();
    await expect(reassignDelegatedTask({ workspaceId: ws, actorId: sup, taskId: t.taskId, newAssigneeId: w2, reason: "w1 on leave" })).resolves.toMatchObject({ assignedUserId: w2 });
    expect((await db.delegatedTask.findFirstOrThrow({ where: { id: t.taskId } })).assignedUserId).toBe(w2);
    expect(await db.auditEvent.count({ where: { workspaceId: ws, eventName: "task.reassigned" } })).toBe(1);
    await db.delegatedTask.update({ where: { id: t.taskId }, data: { status: "IN_PROGRESS", workStartedAt: new Date() } });
    await expect(reassignDelegatedTask({ workspaceId: ws, actorId: owner, taskId: t.taskId, newAssigneeId: w1, reason: "x" })).rejects.toThrow("not started");
  });
});

describe.skipIf(!SHOULD_RUN_DB_TESTS)("[db] reporting-line scope", () => {
  it("once a hierarchy exists a non-owner can only give work inside their subtree; owner is unrestricted; flat workspaces unchanged", async () => {
    const ws = await mkWs(), flat = await mkWs();
    const [owner, boss, lead, w1, w2, fo, fw] = Array.from({ length: 7 }, () => randomUUID());
    for (const u of [owner, boss, lead, w1, w2, fo, fw]) await mkUser(u);
    await db.workspaceMembership.createMany({ data: [
      { userId: owner, workspaceId: ws, role: "owner" }, { userId: boss, workspaceId: ws, role: "admin" },
      { userId: lead, workspaceId: ws, role: "admin", managerId: boss }, { userId: w1, workspaceId: ws, role: "submitter", managerId: lead },
      { userId: w2, workspaceId: ws, role: "submitter" },
      { userId: fo, workspaceId: flat, role: "admin" }, { userId: fw, workspaceId: flat, role: "submitter" },
    ] });
    const as = (workspaceId: string, actorId: string, assignedUserId: string) => assignDelegatedTask({ workspaceId, actorId, title: "t", assignedUserId });
    await expect(as(ws, lead, w1)).resolves.toBeTruthy(); // direct report
    await expect(as(ws, boss, w1)).resolves.toBeTruthy(); // indirect report
    await expect(as(ws, lead, w2)).rejects.toThrow("reporting line"); // outside the subtree
    await expect(as(ws, w1, lead)).rejects.toThrow("reporting line"); // cannot assign upward
    await expect(as(ws, owner, w2)).resolves.toBeTruthy();
    await expect(as(flat, fo, fw)).resolves.toBeTruthy(); // no hierarchy recorded: flat behaviour
    const t = await as(ws, boss, w1);
    await expect(reassignDelegatedTask({ workspaceId: ws, actorId: lead, taskId: t.taskId, newAssigneeId: w2, reason: "x" })).rejects.toThrow("reporting line");
  });
});

describe.skipIf(!SHOULD_RUN_DB_TESTS)("[db] reporting-line management", () => {
  it("records a reporting line under the same guards; refuses self, outsiders, loops and non-admin actors; audits", async () => {
    const { setMemberManager } = await import("@/services/workspace/member-authority.service");
    const ws = await mkWs(), other = await mkWs();
    const [owner, a, b, c, out] = Array.from({ length: 5 }, () => randomUUID());
    for (const u of [owner, a, b, c, out]) await mkUser(u);
    await db.workspaceMembership.createMany({ data: [
      { userId: owner, workspaceId: ws, role: "owner" }, { userId: a, workspaceId: ws, role: "admin" }, { userId: b, workspaceId: ws, role: "submitter" }, { userId: c, workspaceId: ws, role: "submitter" },
      { userId: out, workspaceId: other, role: "submitter" },
    ] });
    await expect(setMemberManager(ws, owner, b, a)).resolves.toEqual({ userId: b, managerId: a });
    await expect(setMemberManager(ws, owner, c, b)).resolves.toBeTruthy();
    await expect(setMemberManager(ws, owner, a, c)).rejects.toThrow("loop"); // a -> c -> b -> a
    await expect(setMemberManager(ws, owner, b, b)).rejects.toThrow("themselves");
    await expect(setMemberManager(ws, owner, b, out)).rejects.toThrow("not an active member"); // other workspace
    await expect(setMemberManager(ws, b, c, a)).rejects.toThrow(); // submitter cannot manage lines
    await expect(setMemberManager(ws, owner, b, null)).resolves.toEqual({ userId: b, managerId: null });
    expect(await db.auditEvent.count({ where: { workspaceId: ws, eventName: "workspace.member_authority_changed" } })).toBe(3);
  });
});
