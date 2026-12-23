// @vitest-environment jsdom
/**
 * FirstRunFlow lifecycle under hostile conditions: business switching, remount/refresh, concurrent/out-of-order loads, a refused
 * first read, and an import that outlasts the polling window. The server-side guarantees are proven in the *.db.test.ts files.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, waitFor, fireEvent, cleanup, act } from "@testing-library/react";

const api = vi.hoisted(() => ({
  context: vi.fn(), result: vi.fn(), markViewed: vi.fn(), accept: vi.fn(), correct: vi.fn(),
  improve: vi.fn(), skipQuestion: vi.fn(), nextQuestion: vi.fn(), feedback: vi.fn(), createBusiness: vi.fn(), improveTarget: vi.fn(),
}));
const retry = vi.hoisted(() => vi.fn());
const active = vi.hoisted(() => ({ id: "bA" as string | null }));
vi.mock("@/lib/owner-first-run-client", () => ({ firstRunApi: api, newIdempotencyKey: () => `key-${Math.random().toString(36).slice(2, 12)}` }));
vi.mock("@/lib/owner-quick-start", () => ({ retryDiagnosis: retry }));
vi.mock("@/context/active-business-context", () => ({ useActiveBusiness: () => ({ refreshBusinesses: vi.fn(), setActiveBusinessId: vi.fn(), activeBusinessId: active.id, loading: false }) }));
vi.mock("@/components/owner/QuickFinancialPicture", () => ({ QuickFinancialPicture: () => <div data-testid="quick-stub" /> }));
vi.mock("@/components/owner/QuickBooksConnectionCard", () => ({ QuickBooksConnectionCard: () => <div data-testid="qbo-card-stub" /> }));
vi.mock("next/link", () => ({ default: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) => <a href={href} {...rest}>{children}</a> }));

import { FirstRunFlow } from "@/components/owner/first-run/FirstRunFlow";
import { buildFirstMoneyRead } from "@/domain/owner-first-run/first-money-read";

const PERIOD = { start: "2026-09-01T00:00:00.000Z", end: "2026-09-30T00:00:00.000Z", state: "completed" as const };
const view = (businessId = "bA") => ({
  read: buildFirstMoneyRead({ period: PERIOD, finding: { title: "Fixed costs are high", summary: "x", sourceMetric: "fixed_cost_ratio", sourceValue: 0.6, evidence: [], missingData: [] }, action: { title: "Review fixed costs", description: "d", ownerRole: "owner", expectedTimeframeDays: 14, verificationMetric: "fixed_cost_ratio" }, dataRequest: null, confidenceScore: 60, evidenceQuality: "GOOD_ESTIMATE", missingEvidence: [] } as never),
  businessId, currency: "GBP", cycleId: "c1", snapshotId: "s1", candidateId: "x", presentedAction: { title: "Review fixed costs", verificationMetric: "fixed_cost_ratio", expectedTimeframeDays: 14 },
  decisionState: null, figures: { revenue: 1, fixedCosts: 1, variableCosts: 1, cashOnHand: 1 }, staleReason: null,
});
const ctx = (id: string, over: Record<string, unknown> = {}) => ({
  state: "NEEDS_EVIDENCE", href: "/owner/first-run", loginHref: "/owner/first-run", facts: {}, suggestedBusinessName: "Maple",
  business: { id, name: `Biz ${id}`, businessType: "laundry_local_service", currency: "GBP" },
  currentSnapshotId: null, latestCycleId: null, diagnosisStale: false, staleReason: null, firstTrustedInteractionAt: null, businessTypes: [], goalFamilies: [],
  evidenceSources: { quickBooks: "HIDDEN", manual: true, poll: false }, ...over,
});
const needsDiagnosis = (id: string, snap: string) => ctx(id, { state: "NEEDS_DIAGNOSIS", currentSnapshotId: snap, evidenceSources: null });
const importing = (id: string) => ctx(id, { evidenceSources: { quickBooks: "IN_PROGRESS", manual: true, poll: true } });

beforeEach(() => {
  vi.clearAllMocks();
  active.id = "bA";
  window.sessionStorage.clear();
  window.history.replaceState(null, "", "/owner/first-run");
  api.markViewed.mockResolvedValue({ ok: true });
  api.result.mockResolvedValue(view());
});
afterEach(() => { cleanup(); vi.useRealTimers(); });


describe("A-06: the first-run flow never shows or acts on another business's context", () => {
  it("B's context failing after A loaded: A's business is gone from the screen, the failure offers Try again, and the retry shows B", async () => {
    let bAttempts = 0;
    api.context.mockImplementation(async (id: string | null) => {
      if (id === "bB") { bAttempts += 1; if (bAttempts === 1) throw new Error("network"); return ctx("bB"); }
      return ctx("bA");
    });
    const { rerender } = render(<FirstRunFlow />);
    await screen.findByText("Biz bA");
    active.id = "bB";
    rerender(<FirstRunFlow />);
    await waitFor(() => expect(screen.getByText(/couldn't load your setup/i)).toBeTruthy());
    expect(screen.queryByText("Biz bA")).toBeNull();
    fireEvent.click(screen.getByText("Try again"));
    await screen.findByText("Biz bB");
    expect(screen.queryByText("Biz bA")).toBeNull();
    expect(bAttempts).toBe(2);
  });

  it("while B is loading, A's business is not rendered (not even for the frame before the request resolves)", async () => {
    let releaseB: (v: unknown) => void = () => undefined;
    api.context.mockImplementation((id: string | null) => (id === "bB" ? new Promise((r) => { releaseB = r; }) : Promise.resolve(ctx("bA"))));
    const { rerender } = render(<FirstRunFlow />);
    await screen.findByText("Biz bA");
    active.id = "bB";
    rerender(<FirstRunFlow />);
    expect(screen.queryByText("Biz bA")).toBeNull();
    await act(async () => releaseB(ctx("bB")));
    await screen.findByText("Biz bB");
  });
});
