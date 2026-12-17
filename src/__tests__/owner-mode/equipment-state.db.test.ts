// @vitest-environment node
/** Equipment is listable and its downtime/maintenance state can change under audit, scoped to the workspace. */
import { describe, it, expect } from "vitest";
import { randomUUID } from "node:crypto";
import { db } from "@/lib/db";
import { SHOULD_RUN_DB_TESTS } from "@/__tests__/test-helpers/db-test-gate";
import { recordEquipment, listEquipment, updateEquipment } from "@/services/owner-mode/equipment.service";

describe.skipIf(!SHOULD_RUN_DB_TESTS)("[db] equipment state", () => {
  it("lists with overdue flag, updates downtime under audit, no-op writes nothing, other tenants cannot touch it", async () => {
    const [u, other] = [randomUUID(), randomUUID()];
    const [a, b] = [randomUUID(), randomUUID()];
    await db.user.create({ data: { id: u, email: `eq-${u}@test.local`, name: "o", isActive: true, hashedPassword: "x", updatedAt: new Date() } });
    for (const [id, n] of [[a, "a"], [b, "b"]] as const) await db.workspace.create({ data: { id, name: `EQ${n}`, slug: `eq-${n}-${id.slice(0, 8)}` } });
    const id = await recordEquipment({ workspaceId: a, actorId: u, equipmentType: "oven", name: "Oven 1", maintenanceDueAt: new Date(Date.now() - 86_400_000) });
    const [row] = await listEquipment(a);
    expect(row).toMatchObject({ id, downtimeState: "up", maintenanceOverdue: true });
    expect(await listEquipment(b)).toEqual([]);
    await expect(updateEquipment({ workspaceId: b, actorId: other, equipmentId: id, downtimeState: "down" })).rejects.toThrow();
    const v = await updateEquipment({ workspaceId: a, actorId: u, equipmentId: id, downtimeState: "down", maintenanceDueAt: new Date(Date.now() + 86_400_000) });
    expect(v).toMatchObject({ downtimeState: "down", maintenanceOverdue: false });
    expect(await db.auditEvent.count({ where: { workspaceId: a, eventName: "owner.equipment_updated" } })).toBe(1);
    await updateEquipment({ workspaceId: a, actorId: u, equipmentId: id, downtimeState: "down" });
    expect(await db.auditEvent.count({ where: { workspaceId: a, eventName: "owner.equipment_updated" } })).toBe(1);
  });
});
