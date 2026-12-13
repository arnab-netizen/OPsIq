/**
 * Jarvis 360 Slice 7 — equipment record service (DI). Owner-entered equipment that
 * feeds the capacity growth gate. Mutations are audited.
 */
import { emitAuditEvent } from "@/infra/audit";
import { AUDIT_EVENTS } from "@/domain/constants/audit-events";
import type { Prisma } from "@/generated/prisma/client";
import { NotFoundError } from "@/infra/errors";

interface EquipmentDb {
  ownerEquipment: { create(args: { data: Record<string, unknown> }): Promise<{ id: string }> };
  ownerBusiness: {
    findFirst(args: { where: { id: string; workspaceId: string; isFixtureBusiness: boolean }; select: { id: true } }): Promise<{ id: string } | null>;
  };
}
export interface EquipmentDeps {
  db: EquipmentDb;
  now?: () => Date;
}
async function resolveDefaultDeps(): Promise<EquipmentDeps> {
  const { db } = await import("@/lib/db");
  return { db: db as unknown as EquipmentDb };
}

export interface RecordEquipmentInput {
  workspaceId: string;
  businessId?: string | null;
  equipmentType: string;
  name: string;
  ratedCapacity?: number | null;
  practicalCapacity?: number | null;
  unit?: string | null;
  utilization?: number | null;
  status?: string;
  downtimeState?: string;
  maintenanceDueAt?: Date | null;
  operatorSkill?: string | null;
  actorId: string;
}

export async function recordEquipment(input: RecordEquipmentInput, injected?: EquipmentDeps): Promise<string> {
  const deps = injected ?? (await resolveDefaultDeps());
  const now = (deps.now ?? (() => new Date()))();

  // Ownership guard: a caller-supplied businessId must resolve to a real business in
  // THIS workspace before it can be stamped on a governed record. Same pattern as
  // founder-recovery/business.service.ts:getBusiness — mirrors the fix already applied
  // to BusinessObjective.businessId (commit 3bf4ca8e) for the same bug class.
  if (input.businessId) {
    const business = await deps.db.ownerBusiness.findFirst({
      where: { id: input.businessId, workspaceId: input.workspaceId, isFixtureBusiness: false },
      select: { id: true },
    });
    if (!business) throw new NotFoundError("OwnerBusiness", input.businessId);
  }

  const created = await deps.db.ownerEquipment.create({
    data: {
      workspaceId: input.workspaceId,
      businessId: input.businessId ?? null,
      equipmentType: input.equipmentType,
      name: input.name,
      ratedCapacity: input.ratedCapacity ?? null,
      practicalCapacity: input.practicalCapacity ?? null,
      unit: input.unit ?? null,
      utilization: input.utilization ?? null,
      status: input.status ?? "operational",
      downtimeState: input.downtimeState ?? "up",
      maintenanceDueAt: input.maintenanceDueAt ?? null,
      operatorSkill: input.operatorSkill ?? null,
      updatedAt: now,
    },
  });
  await emitAuditEvent({
    workspaceId: input.workspaceId,
    eventName: AUDIT_EVENTS.OWNER_EQUIPMENT_RECORDED,
    actorId: input.actorId,
    actorType: "user",
    entityType: "owner_equipment",
    entityId: created.id,
    payload: { name: input.name, type: input.equipmentType },
  });
  return created.id;
}

type EquipmentRow = { id: string; businessId: string | null; equipmentType: string; name: string; status: string; downtimeState: string; utilization: number | null; ratedCapacity: number | null; practicalCapacity: number | null; unit: string | null; maintenanceDueAt: Date | null; operatorSkill: string | null };
export interface EquipmentView { id: string; businessId: string | null; equipmentType: string; name: string; status: string; downtimeState: string; utilization: number | null; ratedCapacity: number | null; practicalCapacity: number | null; unit: string | null; maintenanceDueAt: string | null; maintenanceOverdue: boolean; operatorSkill: string | null }

/** Workspace-scoped list. Overdue maintenance and downtime are surfaced here; the capacity gate reads the same rows live, so an update is a re-evaluation input immediately. */
export async function listEquipment(workspaceId: string, opts: { businessId?: string; now?: Date } = {}): Promise<EquipmentView[]> {
  const { db } = await import("@/lib/db");
  const now = opts.now ?? new Date();
  const rows = await db.ownerEquipment.findMany({ where: { workspaceId, ...(opts.businessId ? { businessId: opts.businessId } : {}) }, orderBy: [{ name: "asc" }, { id: "asc" }], take: 500 });
  return rows.map((r: EquipmentRow) => ({
    id: r.id, businessId: r.businessId, equipmentType: r.equipmentType, name: r.name, status: r.status, downtimeState: r.downtimeState,
    utilization: r.utilization, ratedCapacity: r.ratedCapacity, practicalCapacity: r.practicalCapacity, unit: r.unit,
    maintenanceDueAt: r.maintenanceDueAt ? r.maintenanceDueAt.toISOString() : null,
    maintenanceOverdue: !!r.maintenanceDueAt && r.maintenanceDueAt.getTime() < now.getTime(), operatorSkill: r.operatorSkill,
  }));
}

export interface UpdateEquipmentInput { workspaceId: string; actorId: string; equipmentId: string; status?: string; downtimeState?: "up" | "down"; utilization?: number | null; maintenanceDueAt?: Date | null; practicalCapacity?: number | null }

/** Audited, workspace-scoped state change (downtime, status, maintenance date, utilisation). No-op updates write nothing. */
export async function updateEquipment(input: UpdateEquipmentInput): Promise<EquipmentView> {
  const { db } = await import("@/lib/db");
  const patch: Record<string, unknown> = {};
  for (const k of ["status", "downtimeState", "utilization", "maintenanceDueAt", "practicalCapacity"] as const) if (input[k] !== undefined) patch[k] = input[k];
  if (Object.keys(patch).length === 0) throw new NotFoundError("EquipmentChange", "no fields supplied");
  return db.$transaction(async (tx: Prisma.TransactionClient) => {
    const cur = await tx.ownerEquipment.findFirst({ where: { id: input.equipmentId, workspaceId: input.workspaceId } });
    if (!cur) throw new NotFoundError("OwnerEquipment", input.equipmentId);
    const changed = Object.keys(patch).filter((k) => JSON.stringify((cur as Record<string, unknown>)[k]) !== JSON.stringify(patch[k]));
    if (changed.length > 0) {
      await tx.ownerEquipment.update({ where: { id: cur.id }, data: patch });
      await emitAuditEvent({ workspaceId: input.workspaceId, eventName: AUDIT_EVENTS.OWNER_EQUIPMENT_UPDATED, actorId: input.actorId, actorType: "user", entityType: "owner_equipment", entityId: cur.id, payload: { changed, downtimeState: patch.downtimeState ?? cur.downtimeState } }, tx as never);
    }
    const [view] = (await listEquipmentFrom(tx, input.workspaceId, cur.id));
    return view;
  });
}

async function listEquipmentFrom(tx: Prisma.TransactionClient, workspaceId: string, id: string): Promise<EquipmentView[]> {
  const rows = await tx.ownerEquipment.findMany({ where: { workspaceId, id } });
  const now = Date.now();
  return rows.map((r) => ({ ...r, maintenanceDueAt: r.maintenanceDueAt ? r.maintenanceDueAt.toISOString() : null, maintenanceOverdue: !!r.maintenanceDueAt && r.maintenanceDueAt.getTime() < now }));
}
