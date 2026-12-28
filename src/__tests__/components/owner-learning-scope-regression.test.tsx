/**
 * Learning page: records and controls of a previous viewing scope must never render in the current one.
 *
 * Regression reproduced before the fix: with "all my businesses" shown, narrowing to one business kept the previous
 * (all-businesses) candidate list and its Promote / Reject / Add review controls on screen while the new request was
 * pending and AFTER it failed; a late write continuation then showed its error (or reloaded) under the new scope.
 *
 * Covered: success, failure, delayed and overlapping requests, retry, stale success and stale error responses,
 * scope change during a pending write (failing and succeeding), and "out-of-scope rows and controls never render".
 */
import { describe, it, expect, vi, afterEach, beforeEach } from "vitest";
import { render, cleanup, waitFor, screen, fireEvent, act } from "@testing-library/react";
import OwnerLearningPage from "@/app/(authenticated)/owner/learning/page";
import { ActiveBusinessProvider } from "@/context/active-business-context";

const BIZ_A = { id: "11111111-1111-4111-8111-111111111111", name: "Acme Bakery", currency: "USD" };
const BIZ_B = { id: "22222222-2222-4222-8222-222222222222", name: "Trinity Services", currency: "USD" };
const ok = (data: unknown) => ({ ok: true, status: 200, json: async () => data }) as Response;
const bad = (message: string) => ({ ok: false, status: 500, json: async () => ({ error: message }) }) as Response;
const cand = (id: string, businessId: string) => ({ id, businessId, eligibilityStatus: "LEARNING_ELIGIBLE_VERIFIED_OUTCOME",
  evidenceSourceType: "owner_manual_entry", evidenceSummary: `summary ${id}`, promotionLocked: false, humanReviewed: false, createdAt: new Date().toISOString() });

interface Pending { businessId: string | null; settle: (r: Response) => void }
let lists: Pending[]; let writes: Array<{ url: string; settle: (r: Response) => void }>;

beforeEach(() => {
  lists = []; writes = [];
  window.sessionStorage.clear(); window.localStorage.clear();
  vi.stubGlobal("prompt", vi.fn(() => "no longer relevant"));
  vi.stubGlobal("fetch", vi.fn((input: string | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input.toString();
    if (url.includes("/api/owner/businesses")) return Promise.resolve(ok({ businesses: [BIZ_A, BIZ_B] }));
    if ((init?.method ?? "GET") === "POST") return new Promise<Response>((settle) => writes.push({ url, settle }));
    if (url.includes("/api/owner/learning-candidates")) {
      const businessId = new URL(url, "https://example.com").searchParams.get("businessId");
      return new Promise<Response>((settle) => lists.push({ businessId, settle }));
    }
    return Promise.resolve(ok([]));
  }));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const page = () => render(<ActiveBusinessProvider><OwnerLearningPage /></ActiveBusinessProvider>);
async function req(businessId: string | null, nth = 0): Promise<Pending> {
  await waitFor(() => expect(lists.filter((l) => l.businessId === businessId).length).toBeGreaterThan(nth), { timeout: 3000 });
  return lists.filter((l) => l.businessId === businessId)[nth];
}
const settle = async (p: { settle: (r: Response) => void }, r: Response) => { await act(async () => p.settle(r)); };
const toggle = () => fireEvent.click(screen.getByTestId("learning-scope-toggle"));
const noRows = (...ids: string[]) => ids.forEach((id) => expect(screen.queryByText(`summary ${id}`)).not.toBeInTheDocument());
const noControls = () => ["Promote", "Reject", "Add review", "Reviews & rollback history"].forEach((t) => expect(screen.queryByText(t)).not.toBeInTheDocument());

/** Page in "all businesses" mode showing rows for A (cA) and B (cB). */
async function showingAll() {
  page();
  await settle(await req(BIZ_A.id), ok([cand("cA0", BIZ_A.id)]));
  await waitFor(() => screen.getByTestId("learning-scope-toggle"));
  toggle();
  await settle(await req(null), ok([cand("cA", BIZ_A.id), cand("cB", BIZ_B.id)]));
  await waitFor(() => expect(screen.getByText("summary cB")).toBeInTheDocument());
}

describe("Learning scope change: nothing from the previous scope renders", () => {
  it("while the narrowed request is pending, the all-businesses rows and their controls are gone", async () => {
    await showingAll();
    toggle();                                  // narrow to one business; request not yet answered
    await req(BIZ_A.id, 1);
    noRows("cA", "cB"); noControls();
  });

  it("when the narrowed request FAILS, no old rows or controls remain; an error and a retry are shown", async () => {
    await showingAll();
    toggle();
    await settle(await req(BIZ_A.id, 1), bad("server unavailable"));
    await waitFor(() => expect(screen.getByText(/server unavailable|could not load/i)).toBeInTheDocument());
    noRows("cA", "cB"); noControls();
    expect(screen.getByTestId("learning-retry")).toBeInTheDocument();
  });

  it("retry after a failure loads the current scope and shows only its rows", async () => {
    await showingAll();
    toggle();
    await settle(await req(BIZ_A.id, 1), bad("boom"));
    await waitFor(() => screen.getByTestId("learning-retry"));
    fireEvent.click(screen.getByTestId("learning-retry"));
    await settle(await req(BIZ_A.id, 2), ok([cand("cA2", BIZ_A.id)]));
    await waitFor(() => expect(screen.getByText("summary cA2")).toBeInTheDocument());
    noRows("cB"); expect(screen.queryByText(/boom/)).not.toBeInTheDocument();
  });

  it("overlapping requests: a late response for a superseded scope is ignored, success or failure", async () => {
    await showingAll();
    toggle();                                   // -> A (request #1 for A)
    const staleA = await req(BIZ_A.id, 1);
    toggle();                                   // -> all again (request #2 for all)
    const freshAll = await req(null, 1);
    await settle(freshAll, ok([cand("cB2", BIZ_B.id)]));
    await waitFor(() => expect(screen.getByText("summary cB2")).toBeInTheDocument());
    await settle(staleA, ok([cand("cStale", BIZ_A.id)]));       // late success for the superseded scope
    noRows("cStale");
    toggle();                                   // -> A again, request #3 for A
    const nowA = await req(BIZ_A.id, 2);
    await settle(nowA, ok([cand("cA3", BIZ_A.id)]));
    await waitFor(() => screen.getByText("summary cA3"));
    toggle();                                   // -> all, then a late FAILURE for an older request must not show
    const lateFail = await req(null, 2);
    await settle(lateFail, ok([cand("cB4", BIZ_B.id)]));
    await waitFor(() => screen.getByText("summary cB4"));
    await settle(staleA, bad("stale error"));
    expect(screen.queryByText(/stale error/)).not.toBeInTheDocument();
  });
});

describe("Learning scope change during a pending write", () => {
  async function pendingRejectThenNarrow() {
    await showingAll();
    fireEvent.click(screen.getAllByText("Reject")[1]);   // reject cB while in the all-businesses scope
    await waitFor(() => expect(writes.length).toBe(1));
    toggle();                                            // narrow while the write is in flight
    await settle(await req(BIZ_A.id, 1), ok([cand("cA9", BIZ_A.id)]));
    await waitFor(() => screen.getByText("summary cA9"));
    return writes[0];
  }

  it("a late FAILURE of the write is not shown under the new scope, and the new scope's controls stay usable", async () => {
    const w = await pendingRejectThenNarrow();
    await settle(w, bad("write failed late"));
    expect(screen.queryByText(/write failed late/)).not.toBeInTheDocument();
    noRows("cB");
    expect(screen.getByText("Reject")).not.toBeDisabled();
  });

  it("a late SUCCESS of the write refreshes only the current scope and never renders old rows", async () => {
    const w = await pendingRejectThenNarrow();
    const before = lists.length;
    await settle(w, ok({}));
    const refreshed = await waitFor(() => { expect(lists.length).toBeGreaterThan(before); return lists[lists.length - 1]; });
    expect(refreshed.businessId).toBe(BIZ_A.id);          // the CURRENT scope, not the one the write started in
    await settle(refreshed, ok([cand("cA10", BIZ_A.id)]));
    await waitFor(() => screen.getByText("summary cA10"));
    noRows("cB", "cA");
  });
});
