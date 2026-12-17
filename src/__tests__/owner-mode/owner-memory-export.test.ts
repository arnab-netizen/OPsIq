/**
 * G8: owner-facing memory export is read-only, workspace-scoped and audited; it never mutates or deletes.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const findMany = vi.fn();
const deleteMany = vi.fn();
vi.mock("@/lib/db", () => ({ db: { ownerApprovalMemory: { findMany: (...a: unknown[]) => findMany(...a), deleteMany: (...a: unknown[]) => deleteMany(...a) } }, getDbInstance: vi.fn().mockResolvedValue({}) }));
const emitAuditEvent = vi.fn(async () => "audit-id");
vi.mock("@/infra/audit", () => ({ emitAuditEvent: (...a: unknown[]) => emitAuditEvent(...a) }));
const getMemoryEntries = vi.fn();
vi.mock("@/services/owner-mode/operating-memory.service", () => ({ getMemoryEntries: (...a: unknown[]) => getMemoryEntries(...a) }));

import { exportOwnerMemory } from "@/services/owner-mode/owner-memory-export.service";
import { AUDIT_EVENTS } from "@/domain/constants/audit-events";

const D = new Date("2026-12-01T00:00:00Z");
beforeEach(() => {
  findMany.mockReset(); deleteMany.mockReset(); emitAuditEvent.mockClear(); getMemoryEntries.mockReset();
  findMany.mockResolvedValue([{ scope: "pricing.discount", contentHash: "h1", riskClass: "low", approvalStatus: "approved", version: 1, validUntil: null, createdAt: D }]);
  getMemoryEntries.mockResolvedValue([{ memoryType: "DNR", key: "k", summary: "Do not repeat X", validUntil: D, createdAt: D, data: { secret: "internal" }, sourceId: "src" }]);
});

describe("exportOwnerMemory", () => {
  it("returns the workspace's approvals and operating memory in a stable shape, without internal data blobs or source ids", async () => {
    const out = await exportOwnerMemory({ workspaceId: "ws1", actorId: "u1" });
    expect(out.workspaceId).toBe("ws1");
    expect(out.approvals).toEqual([{ scope: "pricing.discount", contentHash: "h1", riskClass: "low", approvalStatus: "approved", version: 1, validUntil: null, createdAt: D.toISOString() }]);
    expect(out.operatingMemory).toEqual([{ memoryType: "DNR", key: "k", summary: "Do not repeat X", validUntil: D.toISOString(), createdAt: D.toISOString() }]);
    expect(JSON.stringify(out)).not.toContain("internal");
  });
  it("scopes every read to the caller's workspace", async () => {
    await exportOwnerMemory({ workspaceId: "ws1", actorId: "u1" });
    expect(findMany.mock.calls[0][0].where).toEqual({ workspaceId: "ws1" });
    expect(getMemoryEntries).toHaveBeenCalledWith("ws1");
  });
  it("emits one audit event with counts only (no memory content) and never deletes", async () => {
    await exportOwnerMemory({ workspaceId: "ws1", actorId: "u1" });
    expect(emitAuditEvent).toHaveBeenCalledTimes(1);
    const ev = (emitAuditEvent.mock.calls[0] as unknown as [Record<string, unknown>])[0];
    expect(ev.eventName).toBe(AUDIT_EVENTS.OWNER_MEMORY_EXPORTED);
    expect(ev.workspaceId).toBe("ws1");
    expect(ev.payload).toEqual({ approvals: 1, operatingMemory: 1 });
    expect(deleteMany).not.toHaveBeenCalled();
  });
});
