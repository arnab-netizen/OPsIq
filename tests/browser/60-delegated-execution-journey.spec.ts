/**
 * Flow 60 - delegated execution journey: management -> supervisor -> worker -> independent verifier, through the real application
 * pages, sessions and routes. SYNTHETIC DATA: seeded accounts/business/assignments/tasks (scripts/seed-e2e-delegated-journey.ts),
 * simulated evidence fingerprints, no real customer or business outcome. No persona is a platform admin and no capability is mocked.
 * Covers: assigned access, approval requests, bounded approvals (ceiling + reserved class), evidence submission, independent
 * verification, correction request + resubmission, rejection, and focused negative authorization.
 * Reassignment runs through the real owner route (no UI exists for it; the owner leg is an API call from the authenticated owner session).
 * NOT covered here (recorded as open in the ledger): work-breakdown UI, reassessment leg (engagement review cycles need a seeded engagement) and work-breakdown UI.
 */
import { test, expect, type Browser, type BrowserContext, type Page } from "@playwright/test";
import { authenticateUser } from "./helpers";
import { J, J_ACTION_ROUTINE, J_ACTION_FINANCE, J_TASK_RESUBMIT, J_TASK_REJECT, J_TASK_REASSIGN } from "./delegated-journey-fixtures";

type Persona = { email: string; password: string };
async function login(browser: Browser, p: Persona): Promise<{ ctx: BrowserContext; page: Page }> {
  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  await authenticateUser(page, p.email, p.password);
  return { ctx, page };
}
const taskCard = (page: Page, id: string) => page.locator(`[data-testid="work-task"][data-task-id="${id}"]`);
async function submitEvidence(page: Page, taskId: string, note: string, hash: string) {
  await page.goto("/work", { waitUntil: "networkidle" });
  const card = taskCard(page, taskId);
  await card.getByText("Submit evidence", { exact: true }).first().click();
  await card.getByLabel("What was done").fill(note);
  await card.getByLabel("Evidence reference").fill(hash);
  await card.getByRole("button", { name: "Submit evidence" }).click();
  await expect(card.getByTestId("work-notice")).toContainText(/submitted for review/i);
}
async function requestApproval(page: Page, actionId: string, amount: string) {
  await page.goto("/work", { waitUntil: "networkidle" });
  const card = page.locator(`[data-testid="work-action"][data-action-id="${actionId}"]`);
  await card.locator("summary").click();
  await card.getByLabel("Amount at stake").fill(amount);
  await card.getByRole("button", { name: "Request approval" }).click();
  await expect(card.getByTestId("work-request-notice")).toContainText(/Approval requested/i);
}

test.describe.configure({ mode: "serial" });

test.describe("60 - delegated execution journey (synthetic data)", () => {
  let worker: { ctx: BrowserContext; page: Page }, supervisor: { ctx: BrowserContext; page: Page }, verifier: { ctx: BrowserContext; page: Page }, owner: { ctx: BrowserContext; page: Page }, worker2: { ctx: BrowserContext; page: Page };
  test.beforeAll(async ({ browser }) => {
    test.setTimeout(240_000); // sequential real logins against a cold dev server
    const sessions: { ctx: BrowserContext; page: Page }[] = [];
    for (const p of [J.worker, J.supervisor, J.verifier, J.owner, J.worker2]) sessions.push(await login(browser, p));
    [worker, supervisor, verifier, owner, worker2] = sessions as never;
  });
  test.afterAll(async () => { for (const s of [worker, supervisor, verifier, owner, worker2]) await s?.ctx.close(); });

  test("assigned access: the worker sees only their own work and actions", async () => {
    await worker.page.goto("/work", { waitUntil: "networkidle" });
    await expect(worker.page.getByTestId("work-task")).toHaveCount(3);
    await expect(worker.page.getByTestId("work-action")).toHaveCount(2);
    await worker2.page.goto("/work", { waitUntil: "networkidle" });
    await expect(worker2.page.getByTestId("work-empty")).toBeVisible(); // a non-assignee sees none of it
  });

  test("negative authorization: persona restrictions hold server-side", async () => {
    const w = worker.ctx.request, s = supervisor.ctx.request, v = verifier.ctx.request;
    expect((await w.get("/api/proof/review")).status()).toBe(403); // a worker is not a verifier
    expect((await w.get("/api/owner/process-execution")).status()).toBe(403); // no owner surfaces
    expect((await w.patch("/api/owner/approval", { data: { action: "decide", approvalId: "00000000-0000-4000-8000-000000000000", decision: "APPROVED" } })).status()).not.toBe(200);
    expect((await v.post("/api/proof/submit", { data: { taskId: J_TASK_RESUBMIT, submission: { proofType: "photo", fields: { note: "x" } } } })).status()).toBe(403); // a verifier does not submit
    expect([400, 403, 404]).toContain((await v.post("/api/owner/approval", { data: { idempotencyKey: "neg-1", businessId: "00000000-0000-4000-8000-000000000000" } })).status()); // a requester names an assigned action in their own workspace
    expect((await s.get("/api/owner/process-execution")).status()).toBe(403); // a supervisor holds no owner capability
    expect((await s.put("/api/owner/members/" + J.worker.userId + "/approval-grant", { data: { grant: null } })).status()).toBeGreaterThanOrEqual(400); // cannot grant authority
  });

  test("approval requests: routine within ceiling, over ceiling, and a reserved money class", async () => {
    await requestApproval(worker.page, J_ACTION_ROUTINE, "20.00"); // 2000 cents <= 5000 ceiling
    await requestApproval(worker.page, J_ACTION_FINANCE, "0"); // reserved class regardless of amount
    // another requester cannot request for the worker's action
    const r = await worker2.ctx.request.post("/api/owner/approval", { data: { idempotencyKey: "neg-w2", businessId: "d3000000-0000-4000-8000-000000000001", actionId: J_ACTION_ROUTINE, amountCents: 0 } });
    expect(r.status()).toBe(403);
  });

  test("bounded approval: the supervisor decides only what the grant covers", async () => {
    await supervisor.page.goto("/my-decisions", { waitUntil: "networkidle" });
    const items = supervisor.page.getByTestId("decision-item");
    await expect(items).toHaveCount(1); // the reserved money request is not theirs to decide
    await items.first().getByLabel("Rationale").fill("Synthetic: routine within my authority");
    await items.first().getByRole("button", { name: "Approve" }).click();
    await expect(items).toHaveCount(0); // the decided request leaves the supervisor's queue
    const decided = (await (await owner.ctx.request.get("/api/owner/approval?status=APPROVED")).json()).approvals.filter((a: { actionDomain: string }) => a.actionDomain === "OPERATIONS");
    expect(decided.length).toBe(1);
    // the reserved request: the supervisor's direct attempt is refused
    const list = await owner.ctx.request.get("/api/owner/approval?status=PENDING");
    const reserved = (await list.json()).approvals.find((a: { actionDomain: string }) => a.actionDomain === "FINANCE");
    expect(reserved).toBeTruthy();
    const attempt = await supervisor.ctx.request.patch("/api/owner/approval", { data: { action: "decide", approvalId: reserved.id, decision: "APPROVED" } });
    expect(attempt.status()).toBeGreaterThanOrEqual(400);
    // over the ceiling: a second routine request is owner-only
    await requestApproval(worker.page, J_ACTION_ROUTINE, "100.00");
    const over = (await (await owner.ctx.request.get("/api/owner/approval?status=PENDING")).json()).approvals.find((a: { actionDomain: string }) => a.actionDomain === "OPERATIONS"); // the only pending routine request is the over-ceiling one (the first was approved above)
    expect(over).toBeTruthy();
    expect((await supervisor.ctx.request.patch("/api/owner/approval", { data: { action: "decide", approvalId: over.id, decision: "APPROVED" } })).status()).toBeGreaterThanOrEqual(400);
    // the owner decides what the supervisor cannot
    expect((await owner.ctx.request.patch("/api/owner/approval", { data: { action: "decide", approvalId: over.id, decision: "APPROVED", rationale: "Synthetic: owner decision" } })).status()).toBe(200);
  });

  test("evidence: submit, independent verifier asks for more, worker corrects, verifier accepts", async () => {
    await submitEvidence(worker.page, J_TASK_RESUBMIT, "Synthetic: area wiped", "synthetic-hash-aaa");
    await verifier.page.goto("/verify", { waitUntil: "networkidle" });
    const item = verifier.page.getByTestId("verify-item").filter({ hasText: "prep area" });
    await expect(item).toHaveCount(1);
    await item.getByLabel("Reason").fill("Synthetic: please show the sink too");
    await item.getByRole("button", { name: "Ask for more" }).click();
    await expect(verifier.page.getByTestId("verify-item").filter({ hasText: "prep area" })).toHaveCount(0);
    // the submitter can never review their own proof, even by calling the route
    expect((await worker.ctx.request.post("/api/proof/review", { data: { proofId: "00000000-0000-4000-8000-000000000000", to: "ACCEPTED" } })).status()).toBe(403);
    await submitEvidence(worker.page, J_TASK_RESUBMIT, "Synthetic: area and sink wiped", "synthetic-hash-bbb");
    await verifier.page.goto("/verify", { waitUntil: "networkidle" });
    const again = verifier.page.getByTestId("verify-item").filter({ hasText: "prep area" });
    await again.getByRole("button", { name: "Accept" }).click();
    await expect(verifier.page.getByTestId("verify-item").filter({ hasText: "prep area" })).toHaveCount(0);
  });

  test("evidence: the verifier rejects insufficient evidence with a reason", async () => {
    await submitEvidence(worker.page, J_TASK_REJECT, "Synthetic: log recorded", "synthetic-hash-ccc");
    await verifier.page.goto("/verify", { waitUntil: "networkidle" });
    const item = verifier.page.getByTestId("verify-item").filter({ hasText: "fridge" });
    await item.getByLabel("Reason").fill("Synthetic: reading is illegible");
    await item.getByRole("button", { name: "Reject" }).click();
    await expect(verifier.page.getByTestId("verify-item").filter({ hasText: "fridge" })).toHaveCount(0);
  });

  test("reassignment: the owner moves not-yet-started work to another worker; the worker cannot", async () => {
    await worker.page.goto("/work", { waitUntil: "networkidle" });
    await expect(taskCard(worker.page, J_TASK_REASSIGN)).toHaveCount(1);
    // a worker has no authority to reassign work, by route
    const denied = await worker.ctx.request.post(`/api/owner/tasks/${J_TASK_REASSIGN}/reassign`, { data: { newAssigneeId: J.worker2.userId, reason: "Synthetic: self-serve attempt" } });
    expect(denied.status()).toBe(403);
    const moved = await owner.ctx.request.post(`/api/owner/tasks/${J_TASK_REASSIGN}/reassign`, { data: { newAssigneeId: J.worker2.userId, reason: "Synthetic: worker unavailable this shift" } });
    expect(moved.status(), await moved.text()).toBe(200);
    await worker.page.goto("/work", { waitUntil: "networkidle" });
    await expect(taskCard(worker.page, J_TASK_REASSIGN)).toHaveCount(0);
    await worker2.page.goto("/work", { waitUntil: "networkidle" });
    await expect(taskCard(worker2.page, J_TASK_REASSIGN)).toHaveCount(1);
  });

  test("escalation: a worker raises a blocker on their own task; not on someone else's", async () => {
    await worker2.page.goto("/work", { waitUntil: "networkidle" });
    const mine = taskCard(worker2.page, J_TASK_REASSIGN); // moved to worker2 by the reassignment leg
    await mine.getByText("Something is blocking this").click();
    await mine.getByRole("button", { name: "Stock problem" }).click();
    await expect(mine.getByTestId("work-blocker-notice")).toContainText(/Raised/i);
    // the previous assignee can no longer raise one on it, by route
    const denied = await worker.ctx.request.post("/api/employee/escalations", { data: { taskId: J_TASK_REASSIGN, blocker: "stock_issue" } });
    expect(denied.status()).toBe(403);
  });

  test("completion gate: rejected evidence blocks completion and a worker cannot complete work", async () => {
    const blocked = await owner.ctx.request.post("/api/owner/tasks/complete", { data: { taskId: J_TASK_REJECT } });
    expect(blocked.status(), await blocked.text()).toBeGreaterThanOrEqual(400);
    expect((await worker.ctx.request.post("/api/owner/tasks/complete", { data: { taskId: J_TASK_REASSIGN } })).status()).toBe(403);
  });

  test("completion: worker progresses own task, cannot self-approve; owner completes once evidence is accepted", async () => {
    await worker.page.goto("/work", { waitUntil: "networkidle" });
    const card = taskCard(worker.page, J_TASK_RESUBMIT);
    await card.getByRole("button", { name: "Acknowledge" }).click();
    await expect(card.getByTestId("work-task-status")).toHaveText("ACKNOWLEDGED");
    await card.getByRole("button", { name: "Start work" }).click();
    await expect(card.getByTestId("work-task-status")).toHaveText("IN_PROGRESS");
    await card.getByRole("button", { name: "Mark done for review" }).click();
    await expect(card.getByTestId("work-task-status")).toHaveText("COMPLETED_PENDING_REVIEW");
    // a worker can never approve completion, nor move a task that is not theirs
    expect((await worker.ctx.request.patch(`/api/employee/tasks/${J_TASK_RESUBMIT}/status`, { data: { to: "APPROVED_COMPLETE" } })).status()).toBe(422);
    expect((await worker.ctx.request.patch(`/api/employee/tasks/${J_TASK_REASSIGN}/status`, { data: { to: "ACKNOWLEDGED" } })).status()).toBe(403);
    const done = await owner.ctx.request.post("/api/owner/tasks/complete", { data: { taskId: J_TASK_RESUBMIT } });
    expect(done.status(), await done.text()).toBe(200);
    expect(await done.text()).not.toContain("transition_denied");
    await worker.page.goto("/work", { waitUntil: "networkidle" });
    await expect(taskCard(worker.page, J_TASK_RESUBMIT).getByTestId("work-task-status")).toHaveText("APPROVED_COMPLETE");
  });

  test("outcome recording: only the owner records a measured result; workers and verifiers cannot", async () => {
    const biz = "d3000000-0000-4000-8000-000000000001";
    const url = `/api/owner/businesses/${biz}/outcomes`;
    const body = { outcomeStatus: "worked", ownerReportedResult: "Synthetic: prep-area checks completed on time", actualMetricName: "synthetic_checks_on_time_pct", beforeValue: 60, afterValue: 90, evidenceQuality: "moderate" };
    expect((await worker.ctx.request.post(url, { data: body })).status()).toBe(403);
    expect((await verifier.ctx.request.post(url, { data: body })).status()).toBe(403);
    const recorded = await owner.ctx.request.post(url, { data: body });
    expect(recorded.status(), await recorded.text()).toBeLessThan(300);
    const list = await owner.ctx.request.get(url);
    expect(list.status()).toBe(200);
    expect(await list.text()).toContain("synthetic_checks_on_time_pct");
  });
});
