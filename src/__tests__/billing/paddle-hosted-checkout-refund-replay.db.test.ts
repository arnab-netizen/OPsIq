/**
 * [db] Replays GENUINE Paddle sandbox events from an actual hosted checkout (card payment through Paddle.js on /pay)
 * and a full refund adjustment, through the signed webhook route. Only the tenant binding (custom_data) is rewritten to
 * disposable ids; the provider transaction lookup the refund handler performs is served from the real captured transaction.
 * Not production evidence: sandbox only, signature secret is local.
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
const fx = JSON.parse(readFileSync("src/__tests__/billing/fixtures/paddle-sandbox-hosted-checkout-refund.json", "utf8")) as { transaction: Record<string, unknown>; events: Env[] };
const events = [...fx.events].sort((a, b) => a.occurred_at.localeCompare(b.occurred_at));
const REAL_PRICE = (events.find((e) => e.event_type === "subscription.created")!.data.items as Array<{ price: { id: string } }>)[0].price.id;
const SECRET = `whsec_hosted_${randomUUID().slice(0, 8)}`;
const WS = randomUUID(); const USER = randomUUID(); const PLAN_ID = randomUUID();
let acctId = "";

const bound = (e: Env): Env => { const data = { ...e.data }; if ("custom_data" in data) data.custom_data = { workspaceId: WS, billingAccountId: acctId }; return { ...e, data }; };
const post = (e: Env) => {
  const raw = JSON.stringify(bound(e)); const ts = Math.floor(Date.now() / 1000);
  return webhookPOST(new Request("http://test/api/webhooks/paddle", { method: "POST", headers: { "paddle-signature": `ts=${ts};h1=${computePaddleSignature(SECRET, String(ts), raw)}` }, body: raw }));
};

describe.skipIf(!SHOULD_RUN_DB_TESTS)("[db] Paddle hosted checkout + refund (real sandbox events)", () => {
  const saved = { ...process.env };
  beforeAll(async () => {
    await db.workspace.create({ data: { id: WS, name: "Hosted", slug: `hosted-${WS.slice(0, 8)}` } });
    await db.user.create({ data: { id: USER, email: `hosted-${WS.slice(0, 8)}@test.local`, isActive: true, updatedAt: new Date() } });
    await db.plan.create({ data: { id: PLAN_ID, name: `Hosted ${WS.slice(0, 8)}`, priceMonthly: 1, priceYearly: 12, paddlePriceId: REAL_PRICE, active: true } });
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
    process.env.PADDLE_API_KEY = "test_key"; process.env.PADDLE_PRICE_ID = REAL_PRICE; process.env.PADDLE_WEBHOOK_SECRET = SECRET; delete process.env.PADDLE_ENV;
    vi.stubGlobal("fetch", vi.fn(async (url: string) => ({ ok: true, json: async () => String(url).includes(`/transactions/${String(fx.transaction.id)}`) ? { data: fx.transaction } : { data: { id: "txn_hosted0000000000000000001", checkout: { url: "https://pay.test/pay?_ptxn=x" } } } })));
    if (!acctId) { await createCheckout({ workspaceId: WS, actorId: USER }); acctId = (await db.billingAccount.findUnique({ where: { workspaceId: WS } }))!.id; }
  });

  it("a real hosted-checkout payment activates the entitlement; the real approved full refund revokes it, idempotently", async () => {
    const refundEvents = events.filter((e) => e.event_type.startsWith("adjustment."));
    const approved = refundEvents.filter((e) => e.data.status === "approved");
    expect(approved.length, "the sandbox refund must be approved before this acceptance can pass").toBeGreaterThan(0);
    for (const e of events.filter((x) => !x.event_type.startsWith("adjustment."))) expect((await post(e)).status, e.event_type).toBe(200);
    expect((await getBillingStatus(WS)).entitled).toBe(true);
    // A pending refund revokes nothing
    for (const e of refundEvents.filter((x) => x.data.status !== "approved")) expect((await post(e)).status).toBe(200);
    expect((await getBillingStatus(WS)).entitled).toBe(true);
    for (const e of approved) expect((await post(e)).status).toBe(200);
    const sub = await db.subscription.findFirst({ where: { billingAccount: { workspaceId: WS } } });
    expect(sub).toMatchObject({ status: "canceled", cancelReason: "refunded" });
    expect((await getBillingStatus(WS)).entitled).toBe(false);
    for (const e of approved) expect(await (await post(e)).json()).toMatchObject({ duplicate: true });
  });
});
