/**
 * Flow 60 - delegated execution journey: management -> supervisor -> worker -> independent verifier, through the real application
 * pages, sessions and routes. SYNTHETIC DATA: seeded accounts/business/assignments/tasks (scripts/seed-e2e-delegated-journey.ts),
 * simulated evidence fingerprints, no real customer or business outcome. No persona is a platform admin and no capability is mocked.
 * Covers: assigned access, approval requests, bounded approvals (ceiling + reserved class), evidence submission, independent
 * Also covers: supervisor work breakdown (TASK_ASSIGN, no OWNER_MANAGE), consolidated completion, outcome linked to the work item, verification (sole-operator flag asserted), business reassessment.
 * verification, correction request + resubmission, rejection, and focused negative authorization.
 * Reassignment runs through the real owner route (no UI exists for it; the owner leg is an API call from the authenticated owner session).
 */
import { test, expect, type Browser, type BrowserContext, type Page } from "@playwright/test";
import { authenticateUser } from "./helpers";
import { Client } from "pg";
import { J, J_ACTION_ROUTINE, J_ACTION_FINANCE, J_TASK_RESUBMIT, J_TASK_REJECT, J_TASK_REASSIGN, J_PROCESS_TASK_KEY } from "./delegated-journey-fixtures";

type Persona = { email: string; password: string };
async function login(browser: Browser, p: Persona): Promise<{ ctx: BrowserContext; page: Page }> {
  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  await authenticateUser(page, p.email, p.password);
  return { ctx, page };
}
const taskCard = (page: Page, id: string) => page.locator(`[data-testid="work-task"][data-task-id="${id}"]`);
async function submitEvidence(page: Page, taskId: string, note: string, hash: string, type?: string) {
  await page.goto("/work", { waitUntil: "networkidle" });
  const card = taskCard(page, taskId);
  await card.getByText("Submit evidence", { exact: true }).first().click();
  if (type) await card.getByLabel("Evidence type").selectOption(type);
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
  let worker: { ctx: BrowserContext; page: Page }, supervisor: { ctx: BrowserContext; page: Page }, verifier: { ctx: BrowserContext; page: Page }, owner: { ctx: BrowserContext; page: Page }, worker2: { ctx: BrowserContext; page: Page }, owner2: { ctx: BrowserContext; page: Page };
  test.beforeAll(async ({ browser }) => {
    test.setTimeout(240_000); // sequential real logins against a cold dev server
    const sessions: { ctx: BrowserContext; page: Page }[] = [];
    for (const p of [J.worker, J.supervisor, J.verifier, J.owner, J.worker2, J.owner2]) sessions.push(await login(browser, p));
    [worker, supervisor, verifier, owner, worker2, owner2] = sessions as never;
  });
  test.afterAll(async () => { for (const s of [worker, supervisor, verifier, owner, worker2, owner2]) await s?.ctx.close(); });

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

  test("outcome recording authorization: workers and verifiers cannot record a business outcome and nothing is stored", async () => {
    const biz = "d3000000-0000-4000-8000-000000000001";
    const url = `/api/owner/businesses/${biz}/outcomes`;
    const body = { outcomeStatus: "worked", ownerReportedResult: "SYNTHETIC: unauthorised attempt", actualMetricName: "synthetic_unauthorised_metric", beforeValue: 1, afterValue: 2 };
    expect((await worker.ctx.request.post(url, { data: body })).status()).toBe(403);
    expect((await verifier.ctx.request.post(url, { data: body })).status()).toBe(403);
    expect((await supervisor.ctx.request.post(url, { data: body })).status()).toBe(403);
    expect(await (await owner.ctx.request.get(url)).text()).not.toContain("synthetic_unauthorised_metric");
    // the positive path is proven in the next leg, where the outcome is linked to the completed work item (task key), verified and reassessed
  });

  test("work breakdown to measured outcome: supervisor splits approved work, workers execute, verifier accepts, owner finalises, outcome and reassessment follow", async () => {
    test.setTimeout(240_000);
    const processList = async () => ((await (await owner.ctx.request.get("/api/owner/process-execution")).json()) as { tasks?: Array<{ taskKey: string; status: string }> }).tasks?.find((t) => t.taskKey === J_PROCESS_TASK_KEY);
    expect((await processList())?.status).toBe("PROPOSED");

    // negative authorization first: a worker has no breakdown authority, a supervisor has no owner/finalise authority; nothing changes
    expect((await worker.ctx.request.get("/api/supervisor/work-breakdown")).status()).toBe(403);
    expect((await worker.ctx.request.post("/api/supervisor/work-breakdown", { data: { taskKey: J_PROCESS_TASK_KEY, packages: [{ key: "a", assignedUserId: J.worker.userId }, { key: "b", assignedUserId: J.worker2.userId }] } })).status()).toBe(403);
    expect((await supervisor.ctx.request.post("/api/owner/process-execution/delegate", { data: { action: "breakdown", taskKey: J_PROCESS_TASK_KEY, packages: [{ key: "a", assignedUserId: J.worker.userId }, { key: "b", assignedUserId: J.worker2.userId }] } })).status()).toBe(403);
    expect((await processList())?.status).toBe("PROPOSED");

    // a supervisor cannot attach money beyond their delegated authority (task carries none); refused, still unchanged
    const money = await supervisor.ctx.request.post("/api/supervisor/work-breakdown", { data: { taskKey: J_PROCESS_TASK_KEY, packages: [{ key: "a", assignedUserId: J.worker.userId, amountCents: 100, evidenceFor: ["closing checklist photo"] }, { key: "b", assignedUserId: J.worker2.userId, evidenceFor: ["till reconciliation note"] }] } });
    expect(money.status()).toBeGreaterThanOrEqual(400);
    expect((await processList())?.status).toBe("PROPOSED");

    // visibility is scoped like assignment: the supervisor sees their own reports only, never the owner, the verifier (not their report) or themselves
    const visible = (await (await supervisor.ctx.request.get("/api/supervisor/work-breakdown")).json()) as { members: Array<{ userId: string }>; tasks: Array<{ taskKey: string }> };
    expect(visible.members.map((m) => m.userId).sort()).toEqual([J.worker.userId, J.worker2.userId].sort());
    expect(visible.tasks.map((t) => t.taskKey)).toContain(J_PROCESS_TASK_KEY);

    // supervisor breakdown through the page
    await supervisor.page.goto("/work-breakdown", { waitUntil: "networkidle" });
    await supervisor.page.locator("select").first().selectOption({ label: "SYNTHETIC: standardise the closing routine" });
    const pk = supervisor.page.getByTestId("breakdown-package");
    await pk.nth(0).getByLabel("Package name").fill("a");
    await pk.nth(0).getByLabel("What this package covers").fill("SYNTHETIC closing checklist");
    await pk.nth(0).getByLabel("Assign to").selectOption(J.worker.userId);
    await pk.nth(0).getByLabel("Evidence covered").fill("closing checklist photo");
    await pk.nth(1).getByLabel("Package name").fill("b");
    await pk.nth(1).getByLabel("What this package covers").fill("SYNTHETIC till reconciliation");
    await pk.nth(1).getByLabel("Assign to").selectOption(J.worker2.userId);
    await pk.nth(1).getByLabel("Starts after").fill("a");
    await pk.nth(1).getByLabel("Evidence covered").fill("till reconciliation note");
    await supervisor.page.getByRole("button", { name: "Create plan" }).click();
    await expect(supervisor.page.getByTestId("breakdown-notice")).toContainText(/Plan created/i);
    expect((await processList())?.status).toBe("IN_PROGRESS");

    // workers execute their own packages; independent verifier accepts; owner approves each completion
    const idOf = async (w: typeof worker, title: string) => {
      const list = (await (await w.ctx.request.get("/api/employee/tasks")).json()) as unknown;
      const arr = (Array.isArray(list) ? list : (list as { tasks?: unknown[]; data?: unknown[] }).tasks ?? (list as { data?: unknown[] }).data ?? []) as Array<{ id: string; title: string }>;
      return arr.find((t) => t.title.includes(title))!.id;
    };
    const run = async (w: typeof worker, title: string, hash: string) => {
      const id = await idOf(w, title);
      await w.page.goto("/work", { waitUntil: "networkidle" });
      const card = taskCard(w.page, id);
      await card.getByRole("button", { name: "Acknowledge" }).click();
      await expect(card.getByTestId("work-task-status")).toHaveText("ACKNOWLEDGED");
      await card.getByRole("button", { name: "Start work" }).click();
      await expect(card.getByTestId("work-task-status")).toHaveText("IN_PROGRESS");
      await submitEvidence(w.page, id, `SYNTHETIC: ${title} done`, hash, "document");
      await verifier.page.goto("/verify", { waitUntil: "networkidle" });
      const item = verifier.page.getByTestId("verify-item").filter({ hasText: title });
      await expect(item).toHaveCount(1);
      await item.getByRole("button", { name: "Accept" }).click();
      await expect(verifier.page.getByTestId("verify-item").filter({ hasText: title })).toHaveCount(0);
      await w.page.goto("/work", { waitUntil: "networkidle" });
      await taskCard(w.page, id).getByRole("button", { name: "Mark done for review" }).click();
      await expect(taskCard(w.page, id).getByTestId("work-task-status")).toHaveText("COMPLETED_PENDING_REVIEW");
      const done = await owner.ctx.request.post("/api/owner/tasks/complete", { data: { taskId: id } });
      expect(done.status(), await done.text()).toBe(200);
      return id;
    };
    const idA = await run(worker, "SYNTHETIC closing checklist", "synthetic-hash-pkgA");
    // consolidated completion is refused until every package is approved complete
    const FIN = "/api/supervisor/process-tasks/finalize";
    const early = await supervisor.ctx.request.post(FIN, { data: { delegatedTaskId: idA } });
    expect(early.status()).toBe(409);
    await run(worker2, "SYNTHETIC till reconciliation", "synthetic-hash-pkgB");
    // routine closure is delegated: workers and the evidence verifier cannot close work; the supervisor (gep:approve_routine_completion, not an assignee) can, without the owner
    for (const who of [worker, worker2, verifier]) expect((await who.ctx.request.post(FIN, { data: { delegatedTaskId: idA } })).status()).toBe(403);
    expect(((await processList()) as { status: string }).status).toBe("IN_PROGRESS");
    const fin = await supervisor.ctx.request.post(FIN, { data: { delegatedTaskId: idA } });
    expect(fin.status(), await fin.text()).toBe(200);
    expect((await processList())?.status).toBe("COMPLETED");

    // measured outcome linked to the completed work item, then verification and the business reassessment
    const act = (body: Record<string, unknown>) => owner.ctx.request.post("/api/owner/process-execution", { data: { taskKey: J_PROCESS_TASK_KEY, businessId: "d3000000-0000-4000-8000-000000000001", ...body } });
    expect((await worker.ctx.request.post("/api/owner/process-execution", { data: { taskKey: J_PROCESS_TASK_KEY, action: "RECORD_OUTCOME", outcomeStatus: "worked" } })).status()).toBe(403);
    const periodStart = new Date(Date.now() - 14 * 86_400_000).toISOString();
    const periodEnd = new Date(Date.now() - 60_000).toISOString();
    const rec = await act({ action: "RECORD_OUTCOME", outcomeStatus: "worked", measuredValue: 3, measurementPeriodStart: periodStart, measurementPeriodEnd: periodEnd, evidenceRefs: ["delegated-proof:synthetic"], outcomeNotes: "SYNTHETIC: fixture measurement, not a real business result" });
    expect(rec.status(), await rec.text()).toBe(200);
    expect(((await processList()) as { status: string }).status).toBe("OUTCOME_RECORDED");
    // final outcome verification is owner-reserved (gep:verify_final_outcome is non-delegable): neither a worker nor a supervisor nor an evidence verifier can do it
    for (const who of [worker, supervisor, verifier]) {
      expect((await who.ctx.request.post("/api/owner/process-execution", { data: { taskKey: J_PROCESS_TASK_KEY, action: "VERIFY_OUTCOME" } })).status()).toBe(403);
    }
    expect((await verifier.ctx.request.post("/api/verify/outcome", { data: { taskKey: J_PROCESS_TASK_KEY } })).status()).toBe(404);
    expect(((await processList()) as { status: string }).status).toBe("OUTCOME_RECORDED");
    // the owner recorded the outcome, so with a second independent owner-level member available the owner may not verify it
    const selfTry = await act({ action: "VERIFY_OUTCOME", reason: "SYNTHETIC: owner attempts to verify an outcome they recorded" });
    expect(selfTry.status()).toBeGreaterThanOrEqual(400);
    expect(((await processList()) as { status: string }).status).toBe("OUTCOME_RECORDED");
    const ver = await owner2.ctx.request.post("/api/owner/process-execution", { data: { taskKey: J_PROCESS_TASK_KEY, businessId: "d3000000-0000-4000-8000-000000000001", action: "VERIFY_OUTCOME", reason: "SYNTHETIC: independent verification of the fixture outcome (not a real business result)" } });
    const verBody = await ver.json();
    expect(ver.status(), JSON.stringify(verBody)).toBe(200);
    // measured: baseline 6 -> actual 3 against target 2 (direction derived down): improved, but short of target
    expect(verBody.verificationClassification).toBe("PARTIAL_SUCCESS");
    expect(verBody.basis).toBe("MEASURED");
    // independent: the verifier took no part in the work, its closure or the outcome record
    expect(verBody.selfVerified).toBe(false);
    expect(verBody.participantsKnown).toBe(true);

    // persisted records (SYNTHETIC fixtures): measurement, verification and the reassessment linked to the outcome
    const db = new Client({ connectionString: (process.env.DATABASE_URL ?? "").split("?")[0] });
    await db.connect();
    try {
      const o = (await db.query(`select id, task_key, "actualMetricName" m, "beforeValue" b, "afterValue" a, "absoluteChange" ch, "measurementPeriodEnd" pe, evidence_quality_placeholder, verification_classification vc, verified_by_actor_id vb from owner_action_outcomes where task_key = $1`.replace(", evidence_quality_placeholder", ', "evidenceQuality" eq'), [J_PROCESS_TASK_KEY])).rows[0];
      expect(o.m).toBe("synthetic_closing_errors_per_week");
      expect([o.b, o.a, o.ch]).toEqual([6, 3, -3]);
      expect(o.pe).toBeTruthy();
      expect(o.eq).toBe("moderate");
      expect(o.vc).toBe("PARTIAL_SUCCESS");
      expect(o.vb).toBe(J.owner2.userId);
      let ev: Array<{ trigger: string }> = [];
      for (let i = 0; i < 20 && ev.length === 0; i++) {
        ev = (await db.query(`select trigger from owner_reassessment_events where "outcomeId" = $1`, [o.id])).rows;
        if (ev.length === 0) await new Promise((r) => setTimeout(r, 500));
      }
      expect(ev.map((e) => e.trigger)).toContain("verified_outcome");
    } finally { await db.end(); }
    const re = await act({ action: "REQUEST_REASSESSMENT", reason: "SYNTHETIC: re-evaluate after the closing-routine change" });
    const reBody = await re.json();
    expect(re.status(), JSON.stringify(reBody)).toBe(200);
    const reId = reBody.reassessmentId ?? reBody.data?.reassessmentId;
    expect(reId).toBeTruthy();
    const db2 = new Client({ connectionString: (process.env.DATABASE_URL ?? "").split("?")[0] });
    await db2.connect();
    try {
      const row = (await db2.query(`select "businessId", status from owner_reassessment_events where id = $1`, [reId])).rows[0];
      expect(row.businessId).toBe("d3000000-0000-4000-8000-000000000001");
      expect(row.status).toBe("pending");
    } finally { await db2.end(); }
  });
});
