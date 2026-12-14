// @vitest-environment node
/** The process inventory is readable per workspace with a review-due flag; tenants are isolated. */
import { describe, it, expect } from "vitest";
import { randomUUID } from "node:crypto";
import { db } from "@/lib/db";
import { SHOULD_RUN_DB_TESTS } from "@/__tests__/test-helpers/db-test-gate";
import { registerProcess, listProcesses } from "@/services/owner-mode/process-review.service";

describe.skipIf(!SHOULD_RUN_DB_TESTS)("[db] process inventory list", () => {
  it("lists with reviewDue flag and isolates tenants", async () => {
    const [u, a, b] = [randomUUID(), randomUUID(), randomUUID()];
    await db.user.create({ data: { id: u, email: `pl-${u}@test.local`, name: "o", isActive: true, hashedPassword: "x", updatedAt: new Date() } });
    for (const [id, n] of [[a, "a"], [b, "b"]] as const) await db.workspace.create({ data: { id, name: `PL${n}`, slug: `pl-${n}-${id.slice(0, 8)}` } });
    const base = { workspaceId: a, actorId: u, processType: "service", ownerRole: "manager", metric: "on-time %" };
    await registerProcess({ ...base, name: "Opening" });
    const dueId = await registerProcess({ ...base, name: "Closing", reviewFrequencyDays: 7 });
    await db.ownerProcess.update({ where: { id: dueId }, data: { nextReviewAt: new Date(Date.now() - 86_400_000) } });
    const list = await listProcesses(a);
    expect(list.map((p) => p.name)).toEqual(["Closing", "Opening"]);
    expect(list.find((p) => p.name === "Closing")).toMatchObject({ reviewDue: true, ownerRole: "manager" });
    expect(list.find((p) => p.name === "Opening")).toMatchObject({ reviewDue: false });
    expect(await listProcesses(b)).toEqual([]);
  });
});
