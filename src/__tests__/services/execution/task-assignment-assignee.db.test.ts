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
});
