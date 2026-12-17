/**
 * Owner-facing, READ-ONLY export of the workspace's own memory (G8): remembered approvals and current operating memory.
 * Reuses getMemoryEntries (operating memory) and reads OwnerApprovalMemory directly; never mutates, never deletes.
 * Workspace-scoped; every export is audited (the data leaves the system boundary). Reset/delete is deliberately not
 * offered: it removes governed records and needs explicit owner authority.
 */
import { db } from "@/lib/db";
import { emitAuditEvent } from "@/infra/audit";
import { AUDIT_EVENTS } from "@/domain/constants/audit-events";
import { getMemoryEntries } from "@/services/owner-mode/operating-memory.service";

export interface OwnerMemoryExport {
  exportedAt: string;
  workspaceId: string;
  approvals: Array<{
    scope: string;
    contentHash: string;
    riskClass: string;
    approvalStatus: string;
    version: number;
    validUntil: string | null;
    createdAt: string;
  }>;
  operatingMemory: Array<{
    memoryType: string;
    key: string;
    summary: string;
    validUntil: string | null;
    createdAt: string;
  }>;
}

const iso = (d: Date | null | undefined) => (d ? d.toISOString() : null);

export async function exportOwnerMemory(input: { workspaceId: string; actorId: string }): Promise<OwnerMemoryExport> {
  const [approvals, entries] = await Promise.all([
    db.ownerApprovalMemory.findMany({
      where: { workspaceId: input.workspaceId },
      orderBy: { createdAt: "desc" },
      select: { scope: true, contentHash: true, riskClass: true, approvalStatus: true, version: true, validUntil: true, createdAt: true },
    }),
    getMemoryEntries(input.workspaceId),
  ]);
  const out: OwnerMemoryExport = {
    exportedAt: new Date().toISOString(),
    workspaceId: input.workspaceId,
    approvals: approvals.map((a: (typeof approvals)[number]) => ({
      scope: a.scope, contentHash: a.contentHash, riskClass: a.riskClass, approvalStatus: a.approvalStatus,
      version: a.version, validUntil: iso(a.validUntil), createdAt: a.createdAt.toISOString(),
    })),
    operatingMemory: entries.map((e: (typeof entries)[number]) => ({
      memoryType: e.memoryType, key: e.key, summary: e.summary,
      validUntil: iso(e.validUntil), createdAt: e.createdAt.toISOString(),
    })),
  };
  await emitAuditEvent({
    eventName: AUDIT_EVENTS.OWNER_MEMORY_EXPORTED,
    workspaceId: input.workspaceId,
    actorId: input.actorId,
    entityType: "OwnerMemoryExport",
    entityId: input.workspaceId,
    payload: { approvals: out.approvals.length, operatingMemory: out.operatingMemory.length },
  });
  return out;
}
