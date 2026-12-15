/* eslint-disable @typescript-eslint/no-explicit-any -- Prisma rows and seeded payloads are untyped */
/**
 * Approval-waiting alerts (G3) on real Postgres: one idempotent in-app alert per PENDING approval, raised by the
 * scheduler as a system actor to the workspace owner, resolved once the request is decided, fixture businesses
 * excluded, and no owner ⇒ nothing raised (reported, never a silent success).
 * Run: TEST_WITH_DB=true npx vitest run src/__tests__/owner-mode/approval-pending-alerts.db.test.ts
 */
import { describe, it, expect, beforeAll } from "vitest";
import { randomUUID } from "crypto";
import { db } from "@/lib/db";
import { teardownOwnerBusiness } from "../test-helpers/owner-business-teardown";
import { createBusiness } from "@/services/founder-recovery/business.service";
import { scanPendingApprovalAlertsForWorkspace, approvalPendingAlertKey } from "@/services/owner-mode/approval-pending-alerts.service";
import { AUDIT_EVENTS } from "@/domain/constants/audit-events";

const actor = randomUUID();

beforeAll(async () => {
  await db.user.upsert({ where: { id: actor }, update: {}, create: { id: actor, email: `apa-${actor}@example.com`, name: "APA QA", isActive: true, updatedAt: new Date() } });
});

async function seed(withOwner = true) {
  const ws = randomUUID();
  await db.workspace.create({ data: { id: ws, name: "APA WS", slug: `apa-${ws.substring(0, 8)}` } });
  if (withOwner) await db.workspaceMembership.create({ data: { workspaceId: ws, userId: actor, role: "owner", isActive: true } as any });
  const b = await createBusiness({ name: "APA Biz", businessType: "generic_local_service", currency: "INR", b2cSupported: true, b2bSupported: false }, actor, ws);
  return { ws, businessId: b.id as string };
}
const approval = (ws: string, businessId: string, extra: Record<string, unknown> = {}) =>
  db.ownerApprovalRequest.create({ data: { workspaceId: ws, idempotencyKey: randomUUID(), businessId, actionDomain: "marketing", requestedBy: actor, createdBy: actor, ...extra } as any });
async function cleanup(ws: string, businessId: string) {
  await db.alert.deleteMany({ where: { workspaceId: ws } });
  await db.ownerApprovalRequest.deleteMany({ where: { workspaceId: ws } });
  await db.workspaceMembership.deleteMany({ where: { workspaceId: ws } });
  await teardownOwnerBusiness(businessId);
  await db.workspace.delete({ where: { id: ws } }).catch(() => undefined);
}

describe("[db] approval-waiting alerts", () => {
  it("raises one system-actor alert per pending approval, is idempotent, and resolves it once decided", async () => {
    const { ws, businessId } = await seed();
    const a = await approval(ws, businessId);
    const first = await scanPendingApprovalAlertsForWorkspace(ws);
    expect(first).toMatchObject({ recipientFound: true, attempted: 1, created: 1, failed: 0, resolved: 0 });
    const alert = await db.alert.findFirst({ where: { workspaceId: ws, idempotencyKey: approvalPendingAlertKey(a.id) } });
    expect(alert).toMatchObject({ userId: actor, type: "blocked", channel: "in_app", resolvedAt: null });
    const audit = await db.auditEvent.findFirst({ where: { workspaceId: ws, entityId: alert!.id, eventName: AUDIT_EVENTS.ALERT_CREATED } });
    expect(audit!.actorType).toBe("system");
    expect(audit!.actorId).toBeNull();
    // A second scan the same day neither duplicates nor re-counts it as raised.
    const second = await scanPendingApprovalAlertsForWorkspace(ws);
    expect(second).toMatchObject({ attempted: 1, created: 0, alreadyActive: 1, failed: 0 });
    expect(await db.alert.count({ where: { workspaceId: ws, idempotencyKey: approvalPendingAlertKey(a.id) } })).toBe(1);
    // Decided ⇒ the alert is resolved by the next scan.
    await db.ownerApprovalRequest.update({ where: { id: a.id }, data: { status: "APPROVED", decidedById: actor, decidedAt: new Date() } });
    const third = await scanPendingApprovalAlertsForWorkspace(ws);
    expect(third).toMatchObject({ attempted: 0, resolved: 1, failed: 0 });
    expect(await db.alert.count({ where: { workspaceId: ws, idempotencyKey: approvalPendingAlertKey(a.id), resolvedAt: null } })).toBe(0);
    await cleanup(ws, businessId);
  });

  it("raises nothing and reports it when the workspace has no active owner", async () => {
    const { ws, businessId } = await seed(false);
    await approval(ws, businessId);
    const r = await scanPendingApprovalAlertsForWorkspace(ws);
    expect(r).toMatchObject({ recipientFound: false, attempted: 0, created: 0 });
    expect(await db.alert.count({ where: { workspaceId: ws } })).toBe(0);
    await cleanup(ws, businessId);
  });

  it("never raises an alert for a fixture business's approval", async () => {
    const { ws, businessId } = await seed();
    await db.ownerBusiness.update({ where: { id: businessId }, data: { isFixtureBusiness: true } });
    await approval(ws, businessId);
    const r = await scanPendingApprovalAlertsForWorkspace(ws);
    expect(r).toMatchObject({ recipientFound: true, attempted: 0, created: 0 });
    expect(await db.alert.count({ where: { workspaceId: ws } })).toBe(0);
    await cleanup(ws, businessId);
  });
});
