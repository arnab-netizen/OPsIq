/**
 * [db] Replays GENUINE Paddle sandbox webhook payloads (captured from a real sandbox checkout, renewal
 * and scheduled cancellation; emails/addresses removed) through the signed webhook route.
 * Only the tenant binding (custom_data) is rewritten to disposable ids. This proves the handler
 * against real provider payload shapes; it is not a substitute for a live sandbox checkout.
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

type Env = { event_id: string; event_type: string; occurred_at: string; data: Record<string, unknown> };
const events: Env[] = (JSON.parse(readFileSync("src/__tests__/billing/fixtures/paddle-sandbox-real-events.json", "utf8")) as Env[])
  .sort((a, b) => a.occurred_at.localeCompare(b.occurred_at));
const REAL_PRICE: string = events.find((e) => e.event_type === "subscription.created")!.data.items[0].price.id;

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
function post(e: Env) {
  const raw = JSON.stringify(bound(e));
  const ts = Math.floor(Date.now() / 1000);
  return webhookPOST(new Request("http://test/api/webhooks/paddle", {
    method: "POST",
    headers: { "paddle-signature": `ts=${ts};h1=${computePaddleSignature(SECRET, String(ts), raw)}` },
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
    expect((await getBillingStatus(WS)).entitled).toBe(true); // still entitled until the period ends
  });

  it("re-delivering every real event is idempotent", async () => {
    for (const e of events) {
      const r = await post(e);
      expect(r.status).toBe(200);
      expect(await r.json()).toMatchObject({ duplicate: true });
    }
    expect(await db.subscription.count({ where: { billingAccount: { workspaceId: WS } } })).toBe(1);
  });
});
