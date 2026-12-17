/**
 * Audit hash-chain integrity: concurrency, rollback, tamper, historical rows, isolation.
 * Run: TEST_WITH_DB=true npx vitest run src/__tests__/infra/audit-chain-integrity.db.test.ts
 */
import { describe, it, expect, afterEach } from "vitest";
import { randomUUID } from "crypto";
import { db } from "@/lib/db";
import { SHOULD_RUN_DB_TESTS } from "@/__tests__/test-helpers/db-test-gate";
import { emitAuditEvent, verifyAuditChainIntegrity } from "@/infra/audit";

describe.skipIf(!SHOULD_RUN_DB_TESTS)("[db] audit chain integrity", () => {
  const ws: string[] = [];
  async function newWs(): Promise<string> {
    const id = randomUUID();
    ws.push(id);
    await db.workspace.create({ data: { id, name: "Chain WS", slug: `chain-${id.slice(0, 8)}`, updatedAt: new Date() } });
    return id;
  }
  const ev = (workspaceId: string, n: number) =>
    emitAuditEvent({ eventName: "user.email_verified", workspaceId, entityType: "user", entityId: `u${n}` });

  afterEach(async () => {
    if (ws.length) {
      await db.auditEvent.deleteMany({ where: { workspaceId: { in: ws } } }).catch(() => undefined);
      await db.workspace.deleteMany({ where: { id: { in: ws } } }).catch(() => undefined);
      ws.length = 0;
    }
  });

  it("concurrent emits to one workspace do not fork the chain", async () => {
    const w = await newWs();
    await Promise.all(Array.from({ length: 20 }, (_, i) => ev(w, i)));
    const r = await verifyAuditChainIntegrity(w);
    expect(await db.auditEvent.count({ where: { workspaceId: w } })).toBe(20);
    expect(r.isValid).toBe(true);
    expect(r.eventsChecked).toBe(19);
  });

  it("concurrent caller transactions each emitting several events stay chained", async () => {
    const w = await newWs();
    await Promise.all(
      Array.from({ length: 6 }, (_, i) =>
        db.$transaction(async (tx: never) => {
          await emitAuditEvent({ eventName: "user.email_verified", workspaceId: w, entityId: `a${i}` }, tx);
          await emitAuditEvent({ eventName: "user.policy_accepted", workspaceId: w, entityId: `b${i}` }, tx);
        }),
      ),
    );
    const r = await verifyAuditChainIntegrity(w);
    expect(await db.auditEvent.count({ where: { workspaceId: w } })).toBe(12);
    expect(r.isValid).toBe(true);
  });

  it("overlapping caller transactions are serialised by the chain lock (no fork)", async () => {
    const w = await newWs();
    await ev(w, 0);
    const slow = (tag: string, ms: number) =>
      db.$transaction(async (tx: never) => {
        await emitAuditEvent({ eventName: "user.email_verified", workspaceId: w, entityId: tag }, tx);
        await new Promise((r) => setTimeout(r, ms)); // hold the transaction open so the other overlaps
        await emitAuditEvent({ eventName: "user.policy_accepted", workspaceId: w, entityId: tag + "2" }, tx);
      }, { timeout: 20000 });
    // The shared pool has max 1 connection per process, so overlap needs a second client
    // (models a second serverless instance — where a fork could occur).
    const { PrismaClient } = await import("@/generated/prisma/client");
    const { PrismaPg } = await import("@prisma/adapter-pg");
    const other = new PrismaClient({ adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL }) });
    try {
      const fast = async () => {
        await new Promise((r) => setTimeout(r, 100)); // start while "x" holds its transaction open
        await other.$transaction(async (tx) => {
          await emitAuditEvent({ eventName: "user.email_verified", workspaceId: w, entityId: "y" }, tx as never);
        });
      };
      await Promise.all([slow("x", 600), fast()]);
    } finally {
      await other.$disconnect();
    }
    const r = await verifyAuditChainIntegrity(w);
    expect(r.broken).toBe(0);
    expect(r.isValid).toBe(true);
  });

  it("a rolled-back transaction leaves no event and no gap", async () => {
    const w = await newWs();
    await ev(w, 1);
    await expect(
      db.$transaction(async (tx: never) => {
        await emitAuditEvent({ eventName: "user.email_verified", workspaceId: w, entityId: "rolled" }, tx);
        throw new Error("boom");
      }),
    ).rejects.toThrow("boom");
    await ev(w, 2);
    expect(await db.auditEvent.count({ where: { workspaceId: w, entityId: "rolled" } })).toBe(0);
    expect((await verifyAuditChainIntegrity(w)).isValid).toBe(true);
  });

  it("a legacy direct writer is reported UNLINKED, preserved unchanged, and does not poison later links", async () => {
    const w = await newWs();
    await ev(w, 1);
    const legacyId = randomUUID();
    await db.auditEvent.create({
      data: { id: legacyId, workspaceId: w, eventName: "user.email_verified", actorType: "system", occurredAt: new Date(Date.now() + 5), previousHash: null },
    });
    await ev(w, 3);
    await ev(w, 4);
    const r = await verifyAuditChainIntegrity(w);
    expect(r.isValid).toBe(false);
    expect(r.unlinked).toBe(1);
    expect(r.broken).toBe(0);
    expect(r.deficiencies[0].eventId).toBe(legacyId);
    expect(r.verifiedContinuousSince).not.toBeNull();
    const row = await db.auditEvent.findUnique({ where: { id: legacyId } });
    expect(row?.previousHash).toBeNull(); // history not rewritten
  });

  it("tampering and deleting an event are reported BROKEN_LINK", async () => {
    const w = await newWs();
    for (let i = 0; i < 4; i++) await ev(w, i);
    const rows = await db.auditEvent.findMany({ where: { workspaceId: w }, orderBy: { occurredAt: "asc" } });
    await db.auditEvent.update({ where: { id: rows[1].id }, data: { eventName: "user.policy_accepted" } });
    expect((await verifyAuditChainIntegrity(w)).broken).toBe(1);
    await db.auditEvent.delete({ where: { id: rows[2].id } });
    const r = await verifyAuditChainIntegrity(w);
    expect(r.isValid).toBe(false);
    expect(r.broken).toBeGreaterThanOrEqual(1);
    expect(r.trailingEventUnverifiable).toBe(true);
  });

  it("chains are tenant-isolated", async () => {
    const a = await newWs();
    const b = await newWs();
    await Promise.all([ev(a, 1), ev(b, 1), ev(a, 2), ev(b, 2)]);
    expect((await verifyAuditChainIntegrity(a)).isValid).toBe(true);
    expect((await verifyAuditChainIntegrity(b)).isValid).toBe(true);
    expect(await db.auditEvent.count({ where: { workspaceId: a } })).toBe(2);
  });

  // Lock-ordering rule: business-row writes first, audit chain lock last (emitAuditEvent is always
  // the final statement of a transaction). These tests prove the rule is deadlock-free and that the
  // opposite order is detected by PostgreSQL, rolls back whole, and recovers on retry.
  async function twoClients() {
    const { PrismaClient } = await import("@/generated/prisma/client");
    const { PrismaPg } = await import("@prisma/adapter-pg");
    const mk = () => new PrismaClient({ adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL }) });
    return [mk(), mk()] as const;
  }
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

  it("canonical order (business row, then audit) never deadlocks across competing transactions", async () => {
    const w = await newWs();
    await ev(w, 0);
    const [c1, c2] = await twoClients();
    try {
      const run = (c: typeof c1, tag: string) =>
        c.$transaction(async (tx) => {
          await tx.workspace.update({ where: { id: w }, data: { name: `ord-${tag}` } });
          await sleep(150);
          await emitAuditEvent({ eventName: "user.email_verified", workspaceId: w, entityId: tag }, tx as never);
        }, { timeout: 20000 });
      await Promise.all([run(c1, "a"), run(c2, "b")]);
    } finally {
      await Promise.all([c1.$disconnect(), c2.$disconnect()]);
    }
    expect(await db.auditEvent.count({ where: { workspaceId: w } })).toBe(3);
    expect((await verifyAuditChainIntegrity(w)).isValid).toBe(true);
  });

  it("reverse order is a PostgreSQL deadlock: one side aborts whole, retry in canonical order recovers", async () => {
    const w = await newWs();
    await ev(w, 0);
    const [c1, c2] = await twoClients();
    const rev = (c: typeof c1) =>
      c.$transaction(async (tx) => {
        await emitAuditEvent({ eventName: "user.policy_accepted", workspaceId: w, entityId: "rev" }, tx as never); // audit lock first (wrong)
        await sleep(300);
        await tx.workspace.update({ where: { id: w }, data: { name: "rev" } });
      }, { timeout: 20000 });
    const canon = async (c: typeof c1) => {
      await sleep(100);
      return c.$transaction(async (tx) => {
        await tx.workspace.update({ where: { id: w }, data: { name: "canon" } }); // row lock first
        await sleep(300);
        await emitAuditEvent({ eventName: "user.email_verified", workspaceId: w, entityId: "canon" }, tx as never);
      }, { timeout: 20000 });
    };
    try {
      const results = await Promise.allSettled([rev(c1), canon(c2)]);
      const failed = results.filter((r) => r.status === "rejected") as PromiseRejectedResult[];
      expect(failed.length).toBe(1); // exactly one victim; the other commits
      expect(String(failed[0].reason)).toMatch(/deadlock|40P01/i);
      // the victim rolled back whole; the survivor's audit event committed; chain intact
      const names = (await db.auditEvent.findMany({ where: { workspaceId: w } })).map((e) => e.entityId);
      expect(names.filter((n) => n === "rev" || n === "canon").length).toBe(1);
      // recovery: retrying the victim in canonical order succeeds
      await c1.$transaction(async (tx) => {
        await tx.workspace.update({ where: { id: w }, data: { name: "retry" } });
        await emitAuditEvent({ eventName: "user.policy_accepted", workspaceId: w, entityId: "retry" }, tx as never);
      });
    } finally {
      await Promise.all([c1.$disconnect(), c2.$disconnect()]);
    }
    expect((await verifyAuditChainIntegrity(w)).isValid).toBe(true);
  });

  it("tail truncation is detected against a recorded headLink (anchor); deleting the tail is otherwise silent", async () => {
    const w = await newWs();
    for (let i = 0; i < 4; i++) await ev(w, i);
    const before = await verifyAuditChainIntegrity(w);
    expect(before.headLink).toBeTruthy();
    const anchor = before.headLink!;
    expect((await verifyAuditChainIntegrity(w, { anchor })).anchorStatus).toBe("CURRENT_HEAD");
    // a later event is appended: the old anchor is still a link inside the chain
    await ev(w, 9);
    expect((await verifyAuditChainIntegrity(w, { anchor })).anchorStatus).toBe("IN_CHAIN");
    // truncate the two newest events: chain still self-consistent, but the anchor is gone
    const tail = await db.auditEvent.findMany({ where: { workspaceId: w }, orderBy: [{ occurredAt: "desc" }, { id: "desc" }], take: 2 });
    await db.auditEvent.deleteMany({ where: { id: { in: tail.map((t) => t.id) } } });
    const after = await verifyAuditChainIntegrity(w, { anchor });
    expect(after.isValid).toBe(true); // the limitation: self-consistency alone cannot see it
    expect(after.anchorStatus).toBe("MISSING");
  });
});
