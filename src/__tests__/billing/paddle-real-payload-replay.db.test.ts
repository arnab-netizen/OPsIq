/**
 * [db] Replays GENUINE Paddle sandbox webhook payloads (captured from a real sandbox checkout, renewal
 * and scheduled cancellation; emails/addresses removed) through the signed webhook route.
 * Only the tenant binding (custom_data) is rewritten to disposable ids. This proves the handler
 * against real provider payload shapes; it is not a substitute for a live sandbox checkout.
 *
 * Time: entitlement is a function of "now" and the recorded period end (+ the configured grace). The recorded sandbox period ended
 * in the past, so an unpinned clock makes the replay's final-state assertion expire (it did, at the period end + grace). The replay
 * therefore runs on a Date pinned inside the recorded paid period, scoped to each webhook post / status read only (never around the
 * database, the setup or other tests), and a dedicated boundary test asserts entitlement before, at and after expiry.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import { randomUUID } from "crypto";
import { readFileSync } from "fs";
import { db } from "@/lib/db";
import { SHOULD_RUN_DB_TESTS } from "@/__tests__/test-helpers/db-test-gate";
import { POST as webhookPOST } from "@/app/api/webhooks/paddle/route";
import { computePaddleSignature } from "@/services/billing/paddle-signature";
import { createCheckout } from "@/services/billing/checkout.service";
import { getBillingStatus } from "@/services/billing/commercial-access.service";
import { PAST_DUE_GRACE_DAYS } from "@/domain/billing/paddle";

type Env = { event_id: string; event_type: string; occurred_at: string; data: Record<string, unknown> };
const events: Env[] = (JSON.parse(readFileSync("src/__tests__/billing/fixtures/paddle-sandbox-real-events.json", "utf8")) as Env[])
  .sort((a, b) => a.occurred_at.localeCompare(b.occurred_at));
const REAL_PRICE: string = events.find((e) => e.event_type === "subscription.created")!.data.items[0].price.id;

// The recorded final period end (from the genuine payloads) and the moment the paid period + grace lapses.
const finalEvent = events[events.length - 1];
const FINAL_PERIOD_END = new Date((finalEvent.data.current_billing_period as { ends_at: string }).ends_at);
const GRACE_MS = PAST_DUE_GRACE_DAYS * 24 * 60 * 60 * 1000;
const STALE_AT = new Date(FINAL_PERIOD_END.getTime() + GRACE_MS);
/** Replay clock: one day before the recorded period ends, i.e. inside the paid period of the recorded timeline. */
const REPLAY_NOW = new Date(FINAL_PERIOD_END.getTime() - 24 * 60 * 60 * 1000);

/** Runs fn with ONLY Date pinned to `at`, and always restores the real clock (timers, the database and other tests are untouched). */
async function atClock<T>(at: Date, fn: () => Promise<T>): Promise<T> {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(at);
  try { return await fn(); } finally { vi.useRealTimers(); }
}

const SECRET = `whsec_replay_${randomUUID().slice(0, 8)}`;
const WS = randomUUID();
const USER = randomUUID();
const PLAN_ID = randomUUID();
let acctId = "";

function bound(e: Env): Env {
  const data = { ...e.data };
  if ("custom_data" in data) data.custom_data = { workspaceId: WS, billingAccountId: acctId };
  return { ...e, data };
}
function post(e: Env, secret: string = SECRET) {
  return atClock(REPLAY_NOW, () => postNow(e, secret));
}
function postNow(e: Env, secret: string) {
  const raw = JSON.stringify(bound(e));
  const ts = Math.floor(Date.now() / 1000);                     // same pinned Date the route verifies against
  return webhookPOST(new Request("http://test/api/webhooks/paddle", {
    method: "POST",
    headers: { "paddle-signature": `ts=${ts};h1=${computePaddleSignature(secret, String(ts), raw)}` },
    body: raw,
  }));
}

describe.skipIf(!SHOULD_RUN_DB_TESTS)("[db] Paddle real sandbox payload replay", () => {
  const saved = { ...process.env };
  beforeAll(async () => {
    await db.workspace.create({ data: { id: WS, name: "Replay", slug: `replay-${WS.slice(0, 8)}` } });
    await db.user.create({ data: { id: USER, email: `replay-${WS.slice(0, 8)}@test.local`, isActive: true, updatedAt: new Date() } });
    await db.plan.create({ data: { id: PLAN_ID, name: `Replay ${WS.slice(0, 8)}`, priceMonthly: 1, priceYearly: 12, paddlePriceId: REAL_PRICE, active: true } });
  });
  afterAll(async () => {
    await db.webhookEvent.deleteMany({ where: { stripeEventId: { in: events.map((e) => `paddle:${e.event_id}`) } } });
    await db.subscription.deleteMany({ where: { billingAccount: { workspaceId: WS } } });
    await db.billingAccount.deleteMany({ where: { workspaceId: WS } });
    await db.auditEvent.deleteMany({ where: { workspaceId: WS } });
    await db.plan.deleteMany({ where: { id: PLAN_ID } });
    await db.user.deleteMany({ where: { id: USER } });
    await db.workspace.deleteMany({ where: { id: WS } });
    process.env = { ...saved };
  });
  beforeEach(async () => {
    process.env.PADDLE_API_KEY = "test_key";
    process.env.PADDLE_PRICE_ID = REAL_PRICE;
    process.env.PADDLE_WEBHOOK_SECRET = SECRET;
    delete process.env.PADDLE_ENV;
    vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true, json: async () => ({ data: { id: "txn_replay00000000000000000001", checkout: { url: "https://pay.test/pay?_ptxn=x" } } }) })));
    if (!acctId) {
      await createCheckout({ workspaceId: WS, actorId: USER });
      acctId = (await db.billingAccount.findUnique({ where: { workspaceId: WS } }))!.id;
    }
  });

  it("applies the real checkout -> activation -> renewal -> scheduled-cancel sequence and converges on the real final state", async () => {
    expect(events.length).toBeGreaterThanOrEqual(5);
    for (const e of events) {
      const r = await post(e);
      expect(r.status, `${e.event_type} ${e.occurred_at}`).toBe(200);
    }
    const sub = await db.subscription.findFirst({ where: { billingAccount: { workspaceId: WS } } });
    expect(sub).not.toBeNull();
    expect(sub!.status).toBe("active");
    expect(sub!.planId).toBe(PLAN_ID);
    // The last real event is the sandbox scheduled cancellation.
    const last = events[events.length - 1];
    expect(last.event_type).toBe("subscription.updated");
    expect(sub!.cancelAtPeriodEnd).toBe(last.data.scheduled_change?.action === "cancel");
    expect(sub!.currentPeriodEnd?.getTime()).toBe(FINAL_PERIOD_END.getTime());   // the stored period end IS the recorded one
    expect((await atClock(REPLAY_NOW, () => getBillingStatus(WS))).entitled).toBe(true); // still entitled until the period ends
  });

  it("re-delivering every real event is idempotent", async () => {
    for (const e of events) {
      const r = await post(e);
      expect(r.status).toBe(200);
      expect(await r.json()).toMatchObject({ duplicate: true });
    }
    expect(await db.subscription.count({ where: { billingAccount: { workspaceId: WS } } })).toBe(1);
  });

  describe("entitlement boundaries on the recorded timeline (explicit clocks)", () => {
    const at = (ms: number) => new Date(ms);
    const status = (d: Date) => atClock(d, () => getBillingStatus(WS));

    it("grants before expiry, through the grace period, and denies at and after the stale boundary", async () => {
      for (const e of events) expect((await post(e)).status).toBe(200);      // idempotent: converges on the same state
      expect(PAST_DUE_GRACE_DAYS).toBeGreaterThan(0);
      const granted: Array<[string, Date]> = [
        ["inside the recorded paid period", REPLAY_NOW],
        ["exactly at the recorded period end", FINAL_PERIOD_END],
        ["inside the grace period", at(FINAL_PERIOD_END.getTime() + GRACE_MS / 2)],
        ["1 ms before the stale boundary", at(STALE_AT.getTime() - 1)],
      ];
      for (const [label, d] of granted) {
        const st = await status(d);
        expect(st.entitled, label).toBe(true); expect(st.access, label).toBe("paid"); expect(st.paymentProblem, label).toBe(false);
      }
      const denied: Array<[string, Date]> = [
        ["exactly at the stale boundary (period end + grace)", STALE_AT],
        ["1 ms after the stale boundary", at(STALE_AT.getTime() + 1)],
        ["a day after the stale boundary", at(STALE_AT.getTime() + 24 * 60 * 60 * 1000)],
      ];
      for (const [label, d] of denied) {
        const st = await status(d);
        expect(st.entitled, label).toBe(false); expect(st.access, label).toBe("denied"); expect(st.paymentProblem, label).toBe(true);
      }
    });

    it("pins only Date, and only inside the scope: the real clock is restored and webhook verification still rejects forged signatures", async () => {
      const before = Date.now();
      await atClock(REPLAY_NOW, async () => { expect(new Date().getTime()).toBe(REPLAY_NOW.getTime()); });
      expect(vi.isFakeTimers()).toBe(false);
      expect(Date.now()).toBeGreaterThanOrEqual(before);
      expect(Date.now()).toBeGreaterThan(REPLAY_NOW.getTime());              // not left pinned in the past
      const forged = await post(events[0], "whsec_not_the_configured_secret");
      expect(forged.status).toBeGreaterThanOrEqual(400); expect(forged.status).toBeLessThan(500);
    });
  });
});
