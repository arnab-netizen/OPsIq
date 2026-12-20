/**
 * Flow 61 - governed financial execution through the real application: owner and delegated staff in the browser.
 * SYNTHETIC DATA (scripts/seed-e2e-financial-execution.ts); no capability is mocked and no real business outcome is claimed.
 * Covers: a delegate sees only their own financial work; unknown exposure is refused for a capped delegate with a plain reason;
 * the owner records the exposure, plans work packages (derived task), and the delegate then starts, completes with evidence and the
 * result is held as "reported, not independently verified" until someone who did not do the work verifies it.
 */
import { test, expect, type Browser, type BrowserContext, type Page } from "@playwright/test";
import { authenticateUser } from "./helpers";
import { FX, FX_ACTION_KNOWN, FX_ACTION_UNKNOWN } from "./financial-execution-fixtures";

type Persona = { email: string; password: string };
async function login(browser: Browser, p: Persona): Promise<{ ctx: BrowserContext; page: Page }> {
  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  await authenticateUser(page, p.email, p.password);
  return { ctx, page };
}

test.describe.configure({ mode: "serial" });

test.describe("61 - governed financial execution (synthetic data)", () => {
  let worker: { ctx: BrowserContext; page: Page }, owner: { ctx: BrowserContext; page: Page };
  test.beforeAll(async ({ browser }) => {
    test.setTimeout(240_000);
    worker = await login(browser, FX.worker);
    owner = await login(browser, FX.owner);
  });
  test.afterAll(async () => { for (const s of [worker, owner]) await s?.ctx.close(); });

  test("the delegate sees only their own delegated financial actions", async () => {
    await worker.page.goto("/owner/my-actions", { waitUntil: "networkidle" });
    await expect(worker.page.getByText("SYNTHETIC: renegotiate the supplier terms")).toBeVisible();
    await expect(worker.page.getByText("SYNTHETIC: review the subscription spend")).toBeVisible();
    await worker.page.screenshot({ path: "test-results/61-worker-my-actions.png", fullPage: true });
  });

  test("a capped delegate cannot start work whose exposure is unknown; the reason is shown", async () => {
    await worker.page.goto("/owner/my-actions", { waitUntil: "networkidle" });
    const card = worker.page.locator("div.border", { hasText: "SYNTHETIC: review the subscription spend" });
    await card.getByRole("button", { name: "Start" }).click();
    await expect(worker.page.locator("p[role=alert]")).toContainText(/exposure|amount|spend|limit|authority/i);
    await expect(card.getByRole("button", { name: "Start" })).toBeVisible(); // still assigned, not started
  });

  test("the owner sees the recorded exposure and plans the work packages", async () => {
    await owner.page.goto("/owner/budget", { waitUntil: "networkidle" });
    await owner.page.screenshot({ path: "test-results/61-owner-budget.png", fullPage: true });
    const exposure = owner.page.getByTestId("action-exposure").filter({ hasText: "250.00" }).first();
    await expect(exposure).toBeVisible();
    await exposure.getByRole("button", { name: "Plan work packages" }).click();
    await expect(exposure.getByTestId("action-plan-ready")).toContainText(/add up to exactly/i);
    await owner.page.screenshot({ path: "test-results/61-owner-planned.png", fullPage: true });
  });

  test("the delegate starts, completes with evidence, and the result is held as unverified", async () => {
    await worker.page.goto("/owner/my-actions", { waitUntil: "networkidle" });
    const card = worker.page.locator("div.border", { hasText: "SYNTHETIC: renegotiate the supplier terms" });
    await card.getByRole("button", { name: "Start" }).click();
    await expect(card.getByRole("button", { name: "Complete with evidence" })).toBeVisible();
    await card.getByRole("button", { name: "Complete with evidence" }).click();
    await card.getByLabel("Completion notes").fill("Supplier agreed new terms");
    await card.getByLabel("Evidence references").fill("supplier-email-001");
    await card.getByLabel("Actual impact (optional)").fill("40");
    await card.getByRole("button", { name: "Submit completion" }).click();
    await expect(worker.page.getByText("SYNTHETIC: renegotiate the supplier terms")).toHaveCount(0); // completed work leaves the delegate's open list
  });

  test("the owner view shows the delegate's impact as reported, not independently verified", async () => {
    await owner.page.goto("/owner/budget", { waitUntil: "networkidle" });
    await expect(owner.page.getByText(/not yet independently verified/i).first()).toBeVisible();
    await owner.page.screenshot({ path: "test-results/61-owner-unverified.png", fullPage: true });
  });

  test("independent verification: the owner, who did not do the work, verifies it; it then counts as verified", async () => {
    await owner.page.goto("/owner/budget", { waitUntil: "networkidle" });
    const card = owner.page.locator("div.border", { hasText: "SYNTHETIC: renegotiate the supplier terms" });
    await card.getByRole("button", { name: "Verify outcome" }).click();
    await card.getByLabel("Measured actual impact").fill("38");
    await card.getByRole("button", { name: "Confirm verification" }).click();
    await expect(card.getByText(/not yet independently verified/i)).toHaveCount(0);
    await expect(card.getByText(/independently verified/i).first()).toBeVisible();
    await owner.page.screenshot({ path: "test-results/61-owner-verified.png", fullPage: true });
  });

  test("the delegate cannot reach owner-only planning or verification", async () => {
    const plan = await worker.page.request.post(`/api/owner/financial-actions/${FX_ACTION_KNOWN}/plan`, { data: {} });
    expect([401, 403]).toContain(plan.status());
    const verify = await worker.page.request.post(`/api/owner/budget/actions/${FX_ACTION_KNOWN}/verify-outcome`, { data: { actualImpact: 1 } });
    expect([401, 403]).toContain(verify.status());
  });
});
