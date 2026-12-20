/**
 * Flow 61 - governed financial execution through the real application: owner and delegated staff in the browser.
 * SYNTHETIC DATA (scripts/seed-e2e-financial-execution.ts); no capability is mocked and no real business outcome is claimed.
 * Covers: a delegate sees only their own financial work; unknown exposure is refused for a capped delegate with a plain reason;
 * the owner records the exposure, plans work packages (derived task), and the delegate then starts, completes with evidence and the
 * result is held as "reported, not independently verified" until someone who did not do the work verifies it.
 */
import { test, expect, type Browser, type BrowserContext, type Page } from "@playwright/test";
import { authenticateUser } from "./helpers";
import { FX, FX_ACTION_KNOWN, FX_ACTION_UNKNOWN, FX_ACTION_PKG } from "./financial-execution-fixtures";

type Persona = { email: string; password: string };
async function login(browser: Browser, p: Persona): Promise<{ ctx: BrowserContext; page: Page }> {
  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  await authenticateUser(page, p.email, p.password);
  return { ctx, page };
}

test.describe.configure({ mode: "serial" });

test.describe("61 - governed financial execution (synthetic data)", () => {
  let worker: { ctx: BrowserContext; page: Page }, owner: { ctx: BrowserContext; page: Page }, verifier: { ctx: BrowserContext; page: Page };
  test.beforeAll(async ({ browser }) => {
    test.setTimeout(240_000);
    worker = await login(browser, FX.worker);
    owner = await login(browser, FX.owner);
    verifier = await login(browser, FX.verifier);
  });
  test.afterAll(async () => { for (const s of [worker, owner, verifier]) await s?.ctx.close(); });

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

  test("one financial action through delegated work packages, accepted proofs, canonical completion, independent verification and a visible outcome", async () => {
    test.setTimeout(240_000);
    const title = "SYNTHETIC: consolidate the delivery contracts";
    const taskKey = `financial-action:${FX_ACTION_PKG}`;
    const ok = async (r: { status(): number; text(): Promise<string> }, label: string) => { if (r.status() >= 300) throw new Error(`${label}: ${r.status()} ${await r.text()}`); };

    // The owner plans the action (the same route as the "Plan work packages" button), then breaks it into two packages whose amounts add up exactly.
    await ok(await owner.page.request.post(`/api/owner/financial-actions/${FX_ACTION_PKG}/plan`, { data: {} }), "plan");
    const evidence = ["supplier confirmation", "Verification: compare the next invoice"];
    const bd = await owner.page.request.post("/api/owner/process-execution/delegate", { data: { action: "breakdown", taskKey, packages: [
      { key: "terms", title: "Agree the new delivery terms", assignedUserId: FX.worker.userId, amountCents: 12_000, evidenceFor: [evidence[0]] },
      { key: "invoice", title: "Check the next invoice", assignedUserId: FX.worker.userId, amountCents: 8_000, evidenceFor: [evidence[1]] },
    ] } });
    await ok(bd, "breakdown");
    const packages = (await bd.json()).packages as Array<{ taskId: string }>;
    expect(packages).toHaveLength(2);

    // The delegate sees the packages in "My work", acknowledges, starts and submits proof (the delegate-facing routes the page itself uses).
    await worker.page.goto("/work", { waitUntil: "networkidle" });
    await expect(worker.page.getByText("Agree the new delivery terms")).toBeVisible();
    for (const [i, p] of packages.entries()) {
      for (const to of ["ACKNOWLEDGED", "IN_PROGRESS"]) await ok(await worker.page.request.patch(`/api/employee/tasks/${p.taskId}/status`, { data: { to } }), `${to} ${p.taskId}`);
      const sub = await worker.page.request.post("/api/proof/submit", { data: { taskId: p.taskId, submission: { proofType: "document", fields: { note: `package ${i + 1} done` }, fileHash: `${i}`.repeat(64).slice(0, 64).replace(/[^0-9a-f]/g, "a") } } });
      await ok(sub, "proof");
      await ok(await worker.page.request.patch(`/api/employee/tasks/${p.taskId}/status`, { data: { to: "COMPLETED_PENDING_REVIEW" } }), "report done");
    }
    // The owner (not the submitter) reviews each proof, accepts it and approves each package complete.
    for (const p of packages) {
      await ok(await owner.page.request.post(`/api/owner/tasks/${p.taskId}/proof/review`, { data: { to: "ACCEPTED" } }), "review proof");
      await ok(await owner.page.request.post("/api/owner/tasks/complete", { data: { taskId: p.taskId } }), "approve package");
    }
    // Closing the packages completes the CANONICAL budget action (accepted proofs feed it); the result is held as the delegate's report.
    const fin = await owner.page.request.post("/api/owner/process-execution/delegate", { data: { action: "finalize", delegatedTaskId: packages[0].taskId } });
    await ok(fin, "finalize");
    expect((await fin.json()).ok).toBe(true);

    await owner.page.goto("/owner/budget", { waitUntil: "networkidle" });
    await expect(owner.page.locator("div.border", { hasText: title }).getByText(/not yet independently verified/i).first()).toBeVisible();
    await owner.page.screenshot({ path: "test-results/61-packages-completed.png", fullPage: true });

    // Everyone who took part is refused as verifier: the delegate who did the work, and the owner who closed it (an independent verifier exists).
    for (const who of [worker, owner]) {
      const r = await who.page.request.post(`/api/owner/budget/actions/${FX_ACTION_PKG}/verify-outcome`, { data: { actualImpact: 1 } });
      expect([401, 403, 409, 422]).toContain(r.status());
    }
    // A second manager who took no part verifies it, through the page, and it then counts as independently verified (once).
    await verifier.page.goto("/owner/budget", { waitUntil: "networkidle" });
    const vcard = verifier.page.locator("div.border", { hasText: title });
    await vcard.getByRole("button", { name: "Verify outcome" }).click();
    await vcard.getByLabel("Measured actual impact").fill("55");
    await vcard.getByRole("button", { name: "Confirm verification" }).click();
    await expect(vcard.getByText(/not yet independently verified/i)).toHaveCount(0);
    await expect(vcard.getByText(/independently verified/i).first()).toBeVisible();
    // Outcome visibility for the owner, and the linked work was completed with the action (no second, divergent record).
    await owner.page.goto("/owner/budget", { waitUntil: "networkidle" });
    await expect(owner.page.locator("div.border", { hasText: title }).getByText(/independently verified/i).first()).toBeVisible();
    await owner.page.screenshot({ path: "test-results/61-packages-verified.png", fullPage: true });
    const again = await verifier.page.request.post(`/api/owner/budget/actions/${FX_ACTION_PKG}/verify-outcome`, { data: { actualImpact: 55 } });
    expect(again.status()).toBeGreaterThanOrEqual(400); // applied once
  });

  test("the delegate cannot reach owner-only planning or verification", async () => {
    const plan = await worker.page.request.post(`/api/owner/financial-actions/${FX_ACTION_KNOWN}/plan`, { data: {} });
    expect([401, 403]).toContain(plan.status());
    const verify = await worker.page.request.post(`/api/owner/budget/actions/${FX_ACTION_KNOWN}/verify-outcome`, { data: { actualImpact: 1 } });
    expect([401, 403]).toContain(verify.status());
  });
});
