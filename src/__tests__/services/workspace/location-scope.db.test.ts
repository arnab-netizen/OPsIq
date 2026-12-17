/** Workspace locations and location-bound delegation — real services, real Postgres: tenant isolation, scoping, archive, audit. */
import { describe, it, expect } from "vitest";
import { randomUUID } from "node:crypto";
import { db } from "@/lib/db";
import { SHOULD_RUN_DB_TESTS } from "@/__tests__/test-helpers/db-test-gate";
import { createLocation, archiveLocation, scopeMemberToLocation, listLocations } from "@/services/workspace/location.service";
import { assignDelegatedTask } from "@/services/execution/task-assignment.service";

const mkUser = (id: string) => db.user.create({ data: { id, email: `loc-${id}@test.local`, name: "L", isActive: true, hashedPassword: "x", updatedAt: new Date() } });
async function mkWs(members: Array<[string, string]>) {
  const id = randomUUID();
  await db.workspace.create({ data: { id, name: "LOC", slug: `loc-${id.slice(0, 8)}` } });
  for (const [u, role] of members) { await mkUser(u); await db.workspaceMembership.create({ data: { userId: u, workspaceId: id, role, isActive: true } }); }
  return id;
}

describe.skipIf(!SHOULD_RUN_DB_TESTS)("[db] workspace locations and location-bound delegation", () => {
  it("manage needs owner/admin; names unique per workspace; list is workspace-bound", async () => {
    const [o, w, o2] = [randomUUID(), randomUUID(), randomUUID()];
    const ws = await mkWs([[o, "owner"], [w, "submitter"]]); const ws2 = await mkWs([[o2, "owner"]]);
    await expect(createLocation(ws, w, { name: "North" })).rejects.toThrow();
    await createLocation(ws, o, { name: "North" });
    await expect(createLocation(ws, o, { name: "North" })).rejects.toThrow(/already exists/);
    await createLocation(ws2, o2, { name: "North" }); // same name in another workspace is fine
    expect((await listLocations(ws, w)).map((l) => l.name)).toEqual(["North"]);
    await expect(listLocations(ws, o2)).rejects.toThrow(); // other workspace's owner sees nothing here
    expect(await db.auditEvent.count({ where: { workspaceId: ws, eventName: "workspace.location_created" } })).toBe(1);
  });

  it("location-bound work only reaches an owner/admin or a scoped member; foreign and archived locations are refused", async () => {
    const [o, scoped, unscoped, o2] = [randomUUID(), randomUUID(), randomUUID(), randomUUID()];
    const ws = await mkWs([[o, "owner"], [scoped, "submitter"], [unscoped, "submitter"]]); const ws2 = await mkWs([[o2, "owner"]]);
    const loc = (await createLocation(ws, o, { name: "Store 1" })).id;
    const foreign = (await createLocation(ws2, o2, { name: "Store X" })).id;
    expect(await scopeMemberToLocation(ws, o, loc, { userId: scoped })).toEqual({ scoped: true });
    expect(await scopeMemberToLocation(ws, o, loc, { userId: scoped })).toEqual({ scoped: false }); // idempotent
    await expect(scopeMemberToLocation(ws, o, foreign, { userId: scoped })).rejects.toThrow(); // other workspace's location
    const assign = (assignedUserId: string, locationId: string) => assignDelegatedTask({ workspaceId: ws, actorId: o, title: "t", assignedUserId, locationId });
    await expect(assign(scoped, loc)).resolves.toBeTruthy();
    await expect(assign(o, loc)).resolves.toBeTruthy(); // owner is workspace-wide
    await expect(assign(unscoped, loc)).rejects.toThrow(/not assigned to this location/);
    await expect(assign(scoped, foreign)).rejects.toThrow(/not available/);
    await expect(archiveLocation(ws, scoped, loc)).rejects.toThrow();
    expect(await archiveLocation(ws, o, loc)).toEqual({ archived: true });
    expect(await archiveLocation(ws, o, loc)).toEqual({ archived: false });
    await expect(assign(scoped, loc)).rejects.toThrow(/not available/); // archived location grants nothing
    expect(await db.delegatedTask.count({ where: { workspaceId: ws, locationId: loc } })).toBe(2);
  });

  it("a location can be tied to a business of the SAME workspace only; a foreign or unknown business is refused", async () => {
    const [o, o2] = [randomUUID(), randomUUID()];
    const ws = await mkWs([[o, "owner"]]); const ws2 = await mkWs([[o2, "owner"]]);
    const mkBiz = (workspaceId: string) => db.ownerBusiness.create({ data: { id: randomUUID(), workspaceId, name: "B", businessType: "retail", updatedAt: new Date() } });
    const [b, foreignB] = [await mkBiz(ws), await mkBiz(ws2)];
    const loc = await createLocation(ws, o, { name: "Shop", businessId: b.id });
    expect(loc.businessId).toBe(b.id);
    expect((await listLocations(ws, o)).find((l) => l.id === loc.id)?.businessId).toBe(b.id);
    await expect(createLocation(ws, o, { name: "Bad", businessId: foreignB.id })).rejects.toThrow(/not available in this workspace/);
    await expect(createLocation(ws, o, { name: "Bad2", businessId: randomUUID() })).rejects.toThrow(/not available in this workspace/);
    expect((await createLocation(ws, o, { name: "Unlinked" })).businessId).toBeNull();
  });
});
