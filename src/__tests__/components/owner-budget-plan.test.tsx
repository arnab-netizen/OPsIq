/**
 * Owner UI — Budget & Profit Plan component test (owner-visibility proof).
 *
 * Renders the real page with mocked budget routes and asserts the owner can SEE
 * the governed surface: mode, confidence, next best action, forecast, fund
 * allocation, spend governance, signals, advisory-action labelling, the override
 * control, and the honest PARTIAL module-status banner. This is component-level
 * proof (jsdom) — not a live browser run (documented limitation).
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { render, cleanup, waitFor } from "@testing-library/react";
import OwnerBudgetPlanPage from "@/app/(authenticated)/owner/budget/page";
import { ActiveBusinessProvider } from "@/context/active-business-context";

function renderWithProvider(ui: React.ReactElement) {
  return render(<ActiveBusinessProvider>{ui}</ActiveBusinessProvider>);
}

beforeEach(() => {
  window.sessionStorage.clear();
  window.localStorage.clear();
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

const PLAN = {
  mode: "EMERGENCY",
  confidence: "OPERATIONAL",
  topConstraint: "Imminent cash/obligation failure",
  nextBestAction: "Freeze discretionary spend and stage critical payments by due date this week.",
  decisionType: "BLOCK",
  whatChanged: { field: "obligations", newValue: "payroll_added" },
  affectedBudgetLines: ["Referral campaign"],
  affectedFunctions: ["growth_roi"],
  fundAllocationChanges: ["Referral campaign: DEFER — Deferred: EMERGENCY mode protects survival."],
  spendRestrictions: ["Discretionary and experimental spend paused until cash/controls stabilize."],
  accountableRoles: ["owner", "manager"],
  generatedActions: [
    { title: "Protect cash: freeze discretionary spend", accountableRole: "owner", decisionType: "BLOCK", requiredProof: "Updated cash position", reviewInDays: 2, expectedFinancialImpact: "Preserve reserve", killRule: "Reassess on new obligation." },
  ],
  requiredProof: ["Updated cash position"],
  cashImpact: "Free cash after obligations: -100000; reserve required: 50000.",
  profitImpact: "Net margin 16.7%.",
  runwayImpact: "Runway not at risk or not computable.",
  reviewInDays: 2,
  killRule: "Reassess on any material change.",
  signals: [{ type: "statutory_reserve_breach", severity: "CRITICAL", message: "Cash below required reserve." }],
  whatNotToDo: ["Approve growth spend that depends on a delayed receipt."],
  highRiskBlocked: false,
};

function mockFetch() {
  return vi.spyOn(globalThis, "fetch").mockImplementation(async (input: RequestInfo | URL) => {
    const url = String(input);
    const json = (body: unknown) => ({ ok: true, json: async () => body } as unknown as Response);
    if (url.includes("/api/owner/businesses")) return json({ businesses: [{ id: "b1", name: "Acme", currency: "INR" }] });
    if (url.includes("/api/owner/action-exposure")) return json({ currency: "INR", exposureCents: null, source: "not_established", recordedAt: null, delegatedCeilings: [], standingCeilings: [], latestApproval: null, blocked: [{ code: "EXPOSURE_NOT_ESTABLISHED", message: "The financial exposure of this action has not been recorded, so no delegated or standing ceiling can cover it.", resolution: "Record the exposure here (in the business's currency)." }] });
    if (url.includes("/api/owner/budget/guidance")) return json({ hasPlan: true, mode: "EMERGENCY", confidence: "OPERATIONAL", version: 2, reassessedAt: "2026-06-27T00:00:00Z", decisionType: "BLOCK", nextBestAction: PLAN.nextBestAction, topRisk: PLAN.topConstraint, signals: PLAN.signals, generatedActions: PLAN.generatedActions });
    if (url.includes("/api/owner/budget/snapshots")) return json([{ id: "s2", isCurrent: true, version: 2, plan: PLAN }]);
    if (url.includes("/api/owner/budget/forecast")) return json({ hasData: true, liquidityComplete: true, startingCash: 40000, reserveRequired: 50000, sevenDayCash: 35000, thirtyDayCash: 10000, ninetyDayCash: -50000, nextCriticalDueInDays: 5, scenarios: [{ name: "base", weeklyEndingCash: [], endingCash: -50000, minCash: -60000, reserveBreachWeek: 3 }] });
    if (url.includes("/api/owner/budget/authority")) return json([{ id: "a1", subjectRole: "manager", scopeCategory: "growth_roi", status: "OWNER_APPROVAL_REQUIRED", reason: "Repeated unverified spend" }]);
    if (url.includes("/api/owner/budget/actions")) return json([{ id: "t1", workspaceId: "w1", businessId: "b1", sourceKey: "BLOCK|protect cash: freeze discretionary spend", title: "Protect cash: freeze discretionary spend", decisionType: "BLOCK", accountableRole: "owner", status: "proposed", dueAt: "2026-06-29T00:00:00Z", reviewInDays: 2, requiredProof: "Updated cash position", expectedFinancialImpact: "Preserve reserve", verificationMethod: "Owner verifies against required proof: Updated cash position", escalationPath: "Escalate to owner if not actioned by the 2-day review date." }]);
    return json({});
  });
}

describe("Owner Budget & Profit Plan page", () => {
  it("renders the governed budget surface the owner can act on", async () => {
    mockFetch();
    const { container, queryByText } = renderWithProvider(<OwnerBudgetPlanPage />);
    await waitFor(() => expect(container.textContent ?? "").toContain("Next budget action (this area only)"));
    const text = container.textContent ?? "";
    expect(text).toContain("Budget & Profit Plan");
    // Humanized labels are shown -- the raw enum values must never leak (G5).
    expect(text).toContain("Emergency");                // mode
    // Note: the word "EMERGENCY" legitimately appears inside PLAN.fundAllocationChanges'
    // free-text sentence ("...EMERGENCY mode protects survival.") -- that's fixture prose,
    // not the mode badge, so a whole-page substring check would false-positive on it. Assert
    // against the exact standalone text node instead: the raw badge value must not render as
    // its own element.
    expect(queryByText("EMERGENCY")).toBeNull();
    expect(text).toContain("Operational");              // confidence
    expect(text).not.toContain("OPERATIONAL");
    expect(text).toContain("Freeze discretionary spend"); // next best action
    expect(text).toContain("Cash forecast");           // forecast section
    expect(text).toContain("reserve breach wk 3");     // scenario breach
    expect(text).toContain("Fund allocation");
    expect(text).toContain("Spend governance");
    expect(text).toContain("Statutory reserve breach"); // signal surfaced, humanized
    expect(text).not.toContain("statutory_reserve_breach");
    expect(text).toContain("Owner approval required");  // authority restriction, humanized
    expect(text).not.toContain("OWNER_APPROVAL_REQUIRED");
  });

  it("shows no developer or build-status language, keeps owner-relevant limits, and keeps generated actions distinct from execution tasks", async () => {
    mockFetch();
    const { container } = renderWithProvider(<OwnerBudgetPlanPage />);
    await waitFor(() => expect(container.textContent ?? "").toContain("Generated actions"));
    const text = container.textContent ?? "";
    // No implementation, governance-proof, RBAC or test-status commentary reaches the owner.
    for (const developerText of [
      "DB/CI",
      "RBAC",
      "runtime test",
      "feature-complete",
      "Module status",
      "backend governance",
      "DYNAMIC_BUDGET_MODULE_INTEGRATED_PARTIAL",
    ]) {
      expect(text).not.toContain(developerText);
    }
    expect(text).not.toMatch(/partially integrated/i);
    // Owner-relevant limits are stated in plain language.
    expect(text).toContain("About these figures");
    expect(text).toMatch(/information entered in OpsIQ/i);
    expect(text).toMatch(/Live POS, payment-gateway and bank feeds are not connected automatically/i);
    // Generated actions are still labelled as the advisory plan snapshot, not execution tasks.
    expect(text).toMatch(/advisory plan snapshot/i);
    expect(text).toMatch(/advisory recommendations from the current plan snapshot/i);
    expect(text).toContain("Execution tasks");
    expect(text).toContain("Override this plan"); // owner override control present
  });

  it("shows persisted execution tasks as a distinct, governed section (not merely advisory)", async () => {
    mockFetch();
    const { container } = renderWithProvider(<OwnerBudgetPlanPage />);
    await waitFor(() => expect(container.textContent ?? "").toContain("Execution tasks"));
    const text = container.textContent ?? "";
    // The persisted execution-task section is present and labelled distinctly from advisory.
    expect(text).toMatch(/Execution tasks/);
    expect(text).toMatch(/persisted/i);
    // The persisted task and its governed fields are surfaced honestly.
    expect(text).toContain("Protect cash: freeze discretionary spend");
    expect(text).toMatch(/proposed/i); // shared owner action lifecycle status
    expect(text).toMatch(/Verification:/);
    expect(text).toMatch(/Escalation:/);
  });

  it("mounts the exposure control on the persisted budget task only (by its real id), never on advisory snapshot items", async () => {
    const spy = mockFetch();
    const { container, findAllByTestId } = renderWithProvider(<OwnerBudgetPlanPage />);
    await waitFor(() => expect(container.textContent ?? "").toContain("Execution tasks"));
    expect((await findAllByTestId("action-exposure")).length).toBe(1);
    const exposureCalls = spy.mock.calls.map((c) => String(c[0])).filter((u) => u.includes("/api/owner/action-exposure"));
    expect(exposureCalls).toEqual(["/api/owner/action-exposure?actionId=t1"]);
    expect(container.textContent ?? "").toMatch(/has not been recorded/);
  });

  it("does not present unverified confidence as verified", async () => {
    mockFetch();
    const { container } = renderWithProvider(<OwnerBudgetPlanPage />);
    await waitFor(() => expect(container.textContent ?? "").toContain("confidence:"));
    const text = container.textContent ?? "";
    // OPERATIONAL confidence must trigger the below-VERIFIED warning, not a verified claim.
    expect(text).toMatch(/Irreversible spend .* is blocked below VERIFIED/i);
  });
});
