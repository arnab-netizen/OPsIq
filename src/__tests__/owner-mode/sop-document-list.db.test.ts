// @vitest-environment node
/** SOP documents are readable per workspace; approved SOPs past review are flagged stale; retired are hidden by default. */
import { describe, it, expect } from "vitest";
import { randomUUID } from "node:crypto";
import { db } from "@/lib/db";
import { SHOULD_RUN_DB_TESTS } from "@/__tests__/test-helpers/db-test-gate";
import { createSopDraft, approveSopDocument, retireSopDocument, listSopDocuments } from "@/services/owner-mode/sop-document.service";

describe.skipIf(!SHOULD_RUN_DB_TESTS)("[db] SOP document list", () => {
  it("lists with stale flag, hides retired, isolates tenants", async () => {
    const [u, a, b] = [randomUUID(), randomUUID(), randomUUID()];
    await db.user.create({ data: { id: u, email: `sl-${u}@test.local`, name: "o", isActive: true, hashedPassword: "x", updatedAt: new Date() } });
    for (const [id, n] of [[a, "a"], [b, "b"]] as const) await db.workspace.create({ data: { id, name: `SL${n}`, slug: `sl-${n}-${id.slice(0, 8)}` } });
    const mk = (process: string) => createSopDraft({ workspaceId: a, actorId: u, process, title: process, steps: ["s1"], proofRequirements: ["photo"] });
    const [d1, d2, d3] = [await mk("opening"), await mk("closing"), await mk("cleaning")];
    await approveSopDocument(d1, { workspaceId: a, actorId: u, actorIsOwner: true, effectiveDate: new Date(Date.now() - 2 * 86_400_000), reviewDate: new Date(Date.now() - 86_400_000) });
    await approveSopDocument(d2, { workspaceId: a, actorId: u, actorIsOwner: true, reviewDate: new Date(Date.now() + 86_400_000) });
    await approveSopDocument(d3, { workspaceId: a, actorId: u, actorIsOwner: true });
    await retireSopDocument(d3, { workspaceId: a, actorId: u, actorIsOwner: true });
    const list = await listSopDocuments(a);
    expect(list.map((s) => s.process).sort()).toEqual(["closing", "opening"]);
    expect(list.find((s) => s.process === "opening")).toMatchObject({ status: "approved", stale: true });
    expect(list.find((s) => s.process === "closing")).toMatchObject({ stale: false });
    expect((await listSopDocuments(a, { includeRetired: true })).map((s) => s.process).sort()).toEqual(["cleaning", "closing", "opening"]);
    expect(await listSopDocuments(b)).toEqual([]);
  });
});
