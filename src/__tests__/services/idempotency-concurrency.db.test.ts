/**
 * Idempotency concurrency — real PostgreSQL. Concurrent submissions with one key execute at most once; a retry after
 * completion replays the recorded response; another caller or payload is refused; a fresh key (a retry that outlived the
 * client's 30s key window) is a new operation by design.
 * Run: TEST_WITH_DB=true npx vitest run src/__tests__/services/idempotency-concurrency.db.test.ts
 */
import { describe, it, expect, afterEach } from "vitest";
import { randomUUID } from "crypto";
import { db } from "@/lib/db";
import { checkIdempotencyKey, recordIdempotencyResponse } from "@/services/idempotency";

const ws = randomUUID();
const actor = randomUUID();
const keys: string[] = [];
const newKey = () => { const k = `test-${randomUUID()}`; keys.push(k); return k; };
const opts = (idempotencyKey: string, payload: Record<string, unknown> = { n: 1 }, who = actor) =>
  ({ idempotencyKey, operationName: "POST /api/test", workspaceId: ws, actorId: who, payload });

afterEach(async () => { await db.idempotencyRecord.deleteMany({ where: { idempotencyKey: { in: keys } } }); keys.length = 0; });

describe("idempotency concurrency [db]", () => {
  it("10 concurrent submissions with one key: exactly one executes, the rest are refused or replayed, never executed", async () => {
    const k = newKey();
    const results = await Promise.allSettled(Array.from({ length: 10 }, () => checkIdempotencyKey(opts(k))));
    const executed = results.filter((r) => r.status === "fulfilled" && r.value.isNew);
    expect(executed).toHaveLength(1);
    expect(await db.idempotencyRecord.count({ where: { idempotencyKey: k } })).toBe(1);
  });

  it("retry after completion replays the recorded response without executing again", async () => {
    const k = newKey();
    expect((await checkIdempotencyKey(opts(k))).isNew).toBe(true);
    await recordIdempotencyResponse(k, 201, { id: "x" });
    const again = await checkIdempotencyKey(opts(k));
    expect(again.isNew).toBe(false);
    expect(again.cachedResponse).toMatchObject({ status: 201, body: { id: "x" } });
  });

  it("the same key from another actor or with another payload is refused", async () => {
    const k = newKey();
    await checkIdempotencyKey(opts(k));
    await recordIdempotencyResponse(k, 200, {});
    await expect(checkIdempotencyKey(opts(k, { n: 1 }, randomUUID()))).rejects.toThrow(/already been used/);
    await expect(checkIdempotencyKey(opts(k, { n: 2 }))).rejects.toThrow(/different payload/);
  });

  it("a fresh key for the same payload is a new operation (retry beyond the client key window)", async () => {
    const k1 = newKey(); const k2 = newKey();
    expect((await checkIdempotencyKey(opts(k1))).isNew).toBe(true);
    await recordIdempotencyResponse(k1, 200, {});
    expect((await checkIdempotencyKey(opts(k2))).isNew).toBe(true);
  });
});
