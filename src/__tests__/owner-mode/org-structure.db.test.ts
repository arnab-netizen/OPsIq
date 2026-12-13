// @vitest-environment node
/** Optional organisation structure: kinds stay distinct, solo workspaces need nothing, tenant/business isolation holds. */
import { describe, it, expect } from "vitest";
import { randomUUID } from "node:crypto";
import { db } from "@/lib/db";
import { SHOULD_RUN_DB_TESTS } from "@/__tests__/test-helpers/db-test-gate";
import { createOrgUnit, setOrgUnitMember, listOrgStructure } from "@/services/workspace/org-structure.service";

describe.skipIf(!SHOULD_RUN_DB_TESTS)("[db] org structure", () => {
  async function ws(tag: string) {
    const [owner, member, worker] = [randomUUID(), randomUUID(), randomUUID()];
    const id = randomUUID();
    for (const [u, n] of [[owner, "o"], [member, "m"], [worker, "w"]] as const) await db.user.create({ data: { id: u, email: `ou-${tag}-${n}-${u}@test.local`, name: n, isActive: true, hashedPassword: "x", updatedAt: new Date() } });
    await db.workspace.create({ data: { id, name: `OU ${tag}`, slug: `ou-${tag}-${id.slice(0, 8)}` } });
    await db.workspaceMembership.createMany({ data: [{ userId: owner, workspaceId: id, role: "owner" }, { userId: member, workspaceId: id, role: "submitter" }, { userId: worker, workspaceId: id, role: "submitter" }] });
    const biz = await db.ownerBusiness.create({ data: { id: randomUUID(), workspaceId: id, name: `B-${tag}`, businessType: "generic_local_service", createdBy: owner } });
    return { owner, member, worker, id, biz };
  }
  it("solo workspace has no structure; kinds nest correctly; shared service needs explicit served businesses; no cross-tenant references", async () => {
    const a = await ws("a"), b = await ws("b");
    expect(await listOrgStructure(a.id, a.owner)).toEqual([]); // nothing implied, OwnerBusiness is not auto-classified as a legal entity
    const le = await createOrgUnit(a.id, a.owner, { kind: "LEGAL_ENTITY", name: "Acme Trading Pvt", legalDetails: { jurisdiction: "IN" } });
    const dept = await createOrgUnit(a.id, a.owner, { kind: "DEPARTMENT", name: "Operations", parentId: le.id }); // cross-location: no location binding
    await createOrgUnit(a.id, a.owner, { kind: "TEAM", name: "Night shift", parentId: dept.id, businessId: a.biz.id });
    await expect(createOrgUnit(a.id, a.owner, { kind: "LEGAL_ENTITY", name: "Nested", parentId: dept.id })).rejects.toThrow(); // wrong nesting
    await expect(createOrgUnit(a.id, a.owner, { kind: "DEPARTMENT", name: "D2", legalDetails: { legalName: "x" } })).rejects.toThrow(/legal entity/);
    await expect(createOrgUnit(a.id, a.owner, { kind: "TEAM", name: "Shared", sharedService: true })).rejects.toThrow(/serves/);
    await createOrgUnit(a.id, a.owner, { kind: "TEAM", name: "Shared", sharedService: true, servesBusinessIds: [a.biz.id] });
    await expect(createOrgUnit(a.id, a.owner, { kind: "TEAM", name: "Leak", businessId: b.biz.id })).rejects.toThrow(/not in this workspace/); // other tenant's business
    const foreign = await createOrgUnit(b.id, b.owner, { kind: "DEPARTMENT", name: "Theirs" });
    await expect(createOrgUnit(a.id, a.owner, { kind: "TEAM", name: "Leak2", parentId: foreign.id })).rejects.toThrow(/not in this workspace/);
    await expect(setOrgUnitMember(a.id, a.owner, foreign.id, a.member)).rejects.toThrow(/not in this workspace/);
    await expect(setOrgUnitMember(a.id, a.owner, dept.id, b.member)).rejects.toThrow(/active member/); // other tenant's person
    await expect(createOrgUnit(a.id, a.member, { kind: "TEAM", name: "Nope" })).rejects.toThrow(); // non-manager
    expect(await setOrgUnitMember(a.id, a.owner, dept.id, a.member, true)).toMatchObject({ isLead: true });
    expect((await listOrgStructure(a.id, a.owner)).find((u) => u.id === dept.id)?.members).toHaveLength(1);
    expect(await listOrgStructure(b.id, b.owner)).toHaveLength(1); // tenant isolation
  });
});
