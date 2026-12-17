/* eslint-disable @typescript-eslint/no-explicit-any -- Prisma rows and seeded payloads are untyped */
/**
 * Opt-in daily briefing (G2) on real Postgres: default OFF; opt-in is idempotent and audited; one in-app `briefing`
 * alert per opted-in owner per day (never re-raised after being read); empty ⇒ nothing; prior day superseded;
 * non-owner / opted-out ⇒ nothing.
 * Run: TEST_WITH_DB=true npx vitest run src/__tests__/owner-mode/owner-daily-brief.db.test.ts
 */
import { describe, it, expect, beforeAll } from "vitest";
import { randomUUID } from "crypto";
import { db } from "@/lib/db";
import { getDailyBriefPreference, setDailyBriefPreference, raiseDailyBriefsForWorkspace, dailyBriefAlertKey } from "@/services/owner-mode/owner-daily-brief.service";
import { teardownOwnerBusiness } from "../test-helpers/owner-business-teardown";
import { createBusiness } from "@/services/founder-recovery/business.service";
import { AUDIT_EVENTS } from "@/domain/constants/audit-events";

const owner = randomUUID();
const other = randomUUID();
const day1 = new Date("2026-12-16T06:00:00Z");
const day2 = new Date("2026-12-17T06:00:00Z");

beforeAll(async () => {
  for (const id of [owner, other]) await db.user.upsert({ where: { id }, update: {}, create: { id, email: `odb-${id}@example.com`, name: "ODB QA", isActive: true, updatedAt: new Date() } });
});
async function seed() {
  const ws = randomUUID();
  await db.workspace.create({ data: { id: ws, name: "ODB WS", slug: `odb-${ws.substring(0, 8)}` } });
  await db.workspaceMembership.create({ data: { workspaceId: ws, userId: owner, role: "owner", isActive: true } as any });
  return ws;
}
const businesses = new Map<string, string>();
async function pendingApproval(ws: string) {
  if (!businesses.has(ws)) {
    const b = await createBusiness({ name: "ODB Biz", businessType: "generic_local_service", currency: "INR", b2cSupported: true, b2bSupported: false }, owner, ws);
    businesses.set(ws, b.id as string);
  }
  return db.ownerApprovalRequest.create({ data: { workspaceId: ws, idempotencyKey: randomUUID(), businessId: businesses.get(ws), actionDomain: "marketing", requestedBy: owner, createdBy: owner } as any });
}
async function cleanup(ws: string) {
  await db.alert.deleteMany({ where: { workspaceId: ws } });
  await db.ownerApprovalRequest.deleteMany({ where: { workspaceId: ws } });
  await db.ownerDailyBriefPreference.deleteMany({ where: { workspaceId: ws } });
  await db.workspaceMembership.deleteMany({ where: { workspaceId: ws } });
  const bid = businesses.get(ws);
  if (bid) await teardownOwnerBusiness(bid);
  await db.workspace.delete({ where: { id: ws } }).catch(() => undefined);
}

describe("[db] owner daily briefing", () => {
  it("is OFF by default; opting in/out is idempotent and audited only on change", async () => {
    const ws = await seed();
    expect(await getDailyBriefPreference(ws, owner)).toEqual({ enabled: false });
    expect(await setDailyBriefPreference({ workspaceId: ws, userId: owner, enabled: false })).toMatchObject({ changed: false });
    expect(await setDailyBriefPreference({ workspaceId: ws, userId: owner, enabled: true })).toMatchObject({ enabled: true, changed: true });
    expect(await setDailyBriefPreference({ workspaceId: ws, userId: owner, enabled: true })).toMatchObject({ changed: false });
    expect(await getDailyBriefPreference(ws, owner)).toEqual({ enabled: true });
    expect(await db.auditEvent.count({ where: { workspaceId: ws, eventName: AUDIT_EVENTS.OWNER_DAILY_BRIEF_PREFERENCE_SET } })).toBe(1);
    await cleanup(ws);
  });

  it("raises nothing for an owner who has not opted in", async () => {
    const ws = await seed();
    await pendingApproval(ws);
    const r = await raiseDailyBriefsForWorkspace(ws, day1);
    expect(r).toMatchObject({ recipients: 0, created: 0 });
    expect(await db.alert.count({ where: { workspaceId: ws } })).toBe(0);
    await cleanup(ws);
  });

  it("raises one briefing per day, never re-raises a read one, and supersedes yesterday's", async () => {
    const ws = await seed();
    await setDailyBriefPreference({ workspaceId: ws, userId: owner, enabled: true });
    await pendingApproval(ws);
    const first = await raiseDailyBriefsForWorkspace(ws, day1);
    expect(first).toMatchObject({ recipients: 1, created: 1, failed: 0 });
    const alert = await db.alert.findFirst({ where: { workspaceId: ws, idempotencyKey: dailyBriefAlertKey(owner, "2026-12-16") } });
    expect(alert).toMatchObject({ userId: owner, type: "briefing", channel: "in_app", resolvedAt: null });
    expect(["high", "critical"]).toContain(alert!.severity); // critical when the canonical priority pipeline reports a critical card
    expect(alert!.message).toContain("Decisions waiting for you (1)");
    // Owner resolves it; a rescan the same day must not bring it back.
    await db.alert.update({ where: { id: alert!.id }, data: { resolvedAt: day1, isRead: true } });
    const again = await raiseDailyBriefsForWorkspace(ws, day1);
    expect(again).toMatchObject({ created: 0, alreadyRaised: 1 });
    expect(await db.alert.count({ where: { workspaceId: ws, resolvedAt: null } })).toBe(0);
    // Next day: a new briefing; any older open one is superseded.
    await db.alert.update({ where: { id: alert!.id }, data: { resolvedAt: null } });
    const next = await raiseDailyBriefsForWorkspace(ws, day2);
    expect(next).toMatchObject({ created: 1, resolvedPrior: 1 });
    expect(await db.alert.count({ where: { workspaceId: ws, resolvedAt: null } })).toBe(1);
    await cleanup(ws);
  });

  it("skips an empty briefing and never briefs an opted-in non-owner", async () => {
    const ws = await seed();
    await setDailyBriefPreference({ workspaceId: ws, userId: owner, enabled: true });
    const empty = await raiseDailyBriefsForWorkspace(ws, day1);
    expect(empty).toMatchObject({ recipients: 1, created: 0, skippedEmpty: 1 });
    await pendingApproval(ws);
    await db.ownerDailyBriefPreference.create({ data: { workspaceId: ws, userId: other, enabled: true } as any });
    const r = await raiseDailyBriefsForWorkspace(ws, day1);
    expect(r).toMatchObject({ recipients: 1, created: 1 });
    expect(await db.alert.count({ where: { workspaceId: ws, userId: other } })).toBe(0);
    await cleanup(ws);
  });
});
