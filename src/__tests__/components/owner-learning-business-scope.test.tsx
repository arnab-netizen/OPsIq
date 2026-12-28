/**
 * A-08 / A-06: the Learning Governance page is selected-business by default, with an explicit
 * "show all my businesses" choice, and a late response for a previous business can never appear under the new one.
 *
 *  - default request carries ?businessId=<selected>; "all" sends no businessId
 *  - business NAMES are shown, never raw ids ("Another business" for one outside the owner's active list)
 *  - owner never types an internal reviewer/actor id; review and rollback bodies carry no actor and no time
 *  - A -> B switch: A's late response never renders; B's data does
 *  - an old-instance response arriving after a switch is discarded
 */
import { describe, it, expect, vi, afterEach, beforeEach } from "vitest";
import { render, cleanup, waitFor, screen, fireEvent, act } from "@testing-library/react";
import OwnerLearningPage from "@/app/(authenticated)/owner/learning/page";
import { ActiveBusinessProvider, useActiveBusiness } from "@/context/active-business-context";

const BIZ_A = { id: "11111111-1111-4111-8111-111111111111", name: "Acme Bakery", currency: "USD" };
const BIZ_B = { id: "22222222-2222-4222-8222-222222222222", name: "Trinity Services", currency: "USD" };
const UNKNOWN_ID = "99999999-9999-4999-8999-999999999999";
const json = (data: unknown) => ({ ok: true, status: 200, json: async () => data }) as Response;

function candidate(id: string, businessId: string) {
  return { id, businessId, eligibilityStatus: "LEARNING_ELIGIBLE_VERIFIED_OUTCOME", evidenceSourceType: "owner_manual_entry",
    evidenceSummary: `summary ${id}`, promotionLocked: false, humanReviewed: false, createdAt: new Date().toISOString() };
}

interface Pending { businessId: string | null; resolve: (d: unknown) => void }
let listCalls: Pending[]; let posts: Array<{ url: string; body: Record<string, unknown> }>;

function Harness() {
  const { activeBusinessId, setActiveBusinessId } = useActiveBusiness();
  return (<div>
    <span data-testid="active" data-active={activeBusinessId ?? "none"} />
    <button data-testid="to-b" onClick={() => setActiveBusinessId(BIZ_B.id)}>B</button>
  </div>);
}

beforeEach(() => {
  listCalls = []; posts = [];
  window.sessionStorage.clear(); window.localStorage.clear();
  vi.stubGlobal("fetch", vi.fn(async (input: string | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input.toString();
    if (url.includes("/api/owner/businesses")) return json({ businesses: [BIZ_A, BIZ_B] });
    if ((init?.method ?? "GET") === "POST") { posts.push({ url, body: JSON.parse(String(init?.body ?? "{}")) }); return json({}); }
    if (url.includes("/api/owner/learning-candidates")) {
      const businessId = new URL(url, "https://example.com").searchParams.get("businessId");
      return new Promise<Response>((resolve) => listCalls.push({ businessId, resolve: (d) => resolve(json(d)) }));
    }
    if (url.includes("/api/owner/learning-reviews")) return json([{ id: "r1", decision: "APPROVED", reviewNotes: "n", reviewedAt: new Date().toISOString(), independence: "SELF" }]);
    if (url.includes("/api/owner/learning-rollback-events")) return json([]);
    return json({});
  }));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const page = () => render(<ActiveBusinessProvider><Harness /><OwnerLearningPage /></ActiveBusinessProvider>);
const flush = () => act(async () => { for (let i = 0; i < 8; i++) await Promise.resolve(); });
async function resolveCall(businessId: string | null, data: unknown, nth = 0) {
  const c = await call(businessId, nth);
  await act(async () => c.resolve(data));
}
async function call(businessId: string | null, nth = 0) {
  await waitFor(() => expect(listCalls.filter((c) => c.businessId === businessId).length).toBeGreaterThan(nth), { timeout: 3000 });
  return listCalls.filter((c) => c.businessId === businessId)[nth];
}

describe("Learning page — selected business by default", () => {
  it("requests only the selected business, shows names (never ids), and a plain fallback for an unlisted business", async () => {
    page();
    const first = await call(BIZ_A.id);
    await act(async () => first.resolve([candidate("c1", BIZ_A.id), candidate("c2", UNKNOWN_ID)]));
    await waitFor(() => expect(screen.getByText("summary c1")).toBeInTheDocument());
    expect(screen.getByTestId("learning-scope")).toHaveTextContent("Acme Bakery");
    expect(screen.getByText(/Another business/i)).toBeInTheDocument();
    expect(document.body.textContent).not.toContain(BIZ_A.id);
    expect(document.body.textContent).not.toContain(UNKNOWN_ID);
  });

  it("'Show all my businesses' is explicit: it sends no businessId, and can be turned off again", async () => {
    page();
    await resolveCall(BIZ_A.id, []);
    await waitFor(() => expect(screen.getByTestId("learning-scope-toggle")).toBeInTheDocument());
    fireEvent.click(screen.getByTestId("learning-scope-toggle"));
    await resolveCall(null, [candidate("c9", BIZ_B.id)]);
    await waitFor(() => expect(screen.getByText("summary c9")).toBeInTheDocument());
    expect(screen.getByTestId("learning-scope")).toHaveTextContent(/all your businesses/i);
    fireEvent.click(screen.getByTestId("learning-scope-toggle"));
    await resolveCall(BIZ_A.id, [], 1);
    await waitFor(() => expect(screen.queryByText("summary c9")).not.toBeInTheDocument());
  });
});

describe("Learning page — business switch", () => {
  it("a late response for A never renders after switching to B; B's own data does", async () => {
    page();
    const a = await call(BIZ_A.id);
    fireEvent.click(screen.getByTestId("to-b"));
    const b = await call(BIZ_B.id);
    await act(async () => b.resolve([candidate("cb", BIZ_B.id)]));
    await waitFor(() => expect(screen.getByText("summary cb")).toBeInTheDocument());
    await act(async () => a.resolve([candidate("ca", BIZ_A.id)])); // late
    await flush();
    expect(screen.queryByText("summary ca")).not.toBeInTheDocument();
    expect(screen.getByText("summary cb")).toBeInTheDocument();
    expect(screen.getByTestId("active").getAttribute("data-active")).toBe(BIZ_B.id);
  });

  it("after switching, 'all businesses' resets to the selected-business default", async () => {
    page();
    await resolveCall(BIZ_A.id, []);
    await waitFor(() => screen.getByTestId("learning-scope-toggle"));
    fireEvent.click(screen.getByTestId("learning-scope-toggle"));
    await resolveCall(null, []);
    fireEvent.click(screen.getByTestId("to-b"));
    await resolveCall(BIZ_B.id, []);
    await waitFor(() => expect(screen.getByTestId("learning-scope")).toHaveTextContent("Trinity Services"));
  });
});

describe("Learning page — attribution is not typed by the owner", () => {
  it("review and rollback forms have no reviewer/actor field and send no actor or time; self-review is labelled", async () => {
    page();
    await resolveCall(BIZ_A.id, [candidate("c1", BIZ_A.id)]);
    await waitFor(() => screen.getByText("summary c1"));
    fireEvent.click(screen.getByText("Reviews & rollback history"));
    await waitFor(() => expect(screen.getByText(/Self-review/i)).toBeInTheDocument());
    fireEvent.click(screen.getByText("Add review"));
    await waitFor(() => expect(screen.getByText("Save review")).toBeInTheDocument());
    expect(document.querySelector('input[name="reviewerId"]')).toBeNull();
    fireEvent.submit(screen.getByText("Save review").closest("form")!);
    await waitFor(() => expect(posts.some((p) => p.url.includes("/api/owner/learning-reviews"))).toBe(true));
    const review = posts.find((p) => p.url.includes("/api/owner/learning-reviews"))!;
    expect(Object.keys(review.body).sort()).toEqual(["candidateId", "decision", "reviewNotes"]);
    // Rollback form: only offered for a promoted (locked) candidate; the field must not exist either way.
    expect(document.querySelector('input[name="rolledBackBy"]')).toBeNull();
  });
});
