/**
 * Engagement experiments page — jsdom proof: lists experiments from the API, offers Approve only for drafts, posts the
 * proposal exactly as the API contract expects, and shows an honest refusal.
 */
import { describe, it, expect, afterEach, vi } from "vitest";
import { Suspense } from "react";
import { render, screen, cleanup, fireEvent, waitFor } from "@testing-library/react";
import ExperimentsPage from "@/app/(authenticated)/engagements/[engagementId]/experiments/page";

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });
const ENG = "11111111-1111-4111-8111-111111111111";
const exp = (id: string, status: string) => ({ id, name: `Exp ${id}`, status, plan: { hypothesis: { statement: "If we do X then Y improves", successCriterion: "Y up", successThreshold: 10, failureThreshold: -5, testDurationWeeks: 4 }, riskLevel: "low", rigorLevel: "standard" }, result: null });
// A pre-settled thenable lets React's `use()` read the params synchronously (no suspension in jsdom).
const settled = Object.assign(Promise.resolve({ engagementId: ENG }), { status: "fulfilled", value: { engagementId: ENG } });
const mount = () => render(<Suspense fallback="loading"><ExperimentsPage params={settled} /></Suspense>);

describe("Experiments page", () => {
  it("lists experiments; Approve only on drafts, Start only on approved; approving posts to the lifecycle route", async () => {
    const calls: string[] = [];
    vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
      if (init?.method === "POST") { calls.push(url); return new Response("{}", { status: 200 }); }
      return new Response(JSON.stringify({ experiments: [exp("a", "draft"), exp("b", "approved"), exp("c", "active")] }), { status: 200 });
    }));
    mount();
    expect(await screen.findByText("Exp a")).toBeTruthy();
    expect(screen.getAllByText("Approve")).toHaveLength(1);
    expect(screen.getAllByText("Start")).toHaveLength(1);
    fireEvent.click(screen.getByText("Approve"));
    await waitFor(() => expect(calls).toEqual([`/api/engagements/${ENG}/experiments/a/approve`]));
  });

  it("shows a refusal when the server rejects the proposal", async () => {
    vi.stubGlobal("fetch", vi.fn(async (_u: string, init?: RequestInit) => (init?.method === "POST" ? new Response("{}", { status: 403 }) : new Response(JSON.stringify({ experiments: [] }), { status: 200 }))));
    mount();
    expect(await screen.findByText("No experiments yet.")).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Hypothesis type"), { target: { value: "cost_reduction" } });
    fireEvent.click(screen.getByText("Save as draft"));
    expect(await screen.findByRole("alert")).toBeTruthy();
  });

  it("offers every recovered hypothesis type and posts approvals/dependencies; records result for completed and learning for analyzed", async () => {
    const posts: Array<{ url: string; body: Record<string, unknown> }> = [];
    vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
      if (init?.method === "POST") { posts.push({ url, body: JSON.parse((init.body as string) ?? "{}") }); return new Response("{}", { status: 200 }); }
      return new Response(JSON.stringify({ experiments: [exp("d", "completed"), exp("e", "analyzed")] }), { status: 200 });
    }));
    mount();
    await screen.findByText("Exp d");
    expect(screen.getByLabelText("Hypothesis type").querySelectorAll("option")).toHaveLength(8); // placeholder + 7 recovered types
    // result
    fireEvent.change(screen.getByLabelText("Outcome d"), { target: { value: "success" } });
    fireEvent.change(screen.getByLabelText("Trend d"), { target: { value: "increasing" } });
    fireEvent.change(screen.getByLabelText("Measured value d"), { target: { value: "12" } });
    fireEvent.change(screen.getByLabelText("Change d"), { target: { value: "3" } });
    fireEvent.change(screen.getByLabelText("Actual cost d"), { target: { value: "100" } });
    fireEvent.change(screen.getByLabelText("ROI d"), { target: { value: "1.5" } });
    fireEvent.change(screen.getByLabelText("Data quality d"), { target: { value: "high" } });
    fireEvent.click(screen.getByText("Record result"));
    await waitFor(() => expect(posts.some((p) => p.url.endsWith("/d/result"))).toBe(true));
    expect(posts.find((p) => p.url.endsWith("/d/result"))!.body).toMatchObject({ classification: "success", primaryMetricValue: 12, roi: 1.5, dataQuality: "high" });
    // learning
    fireEvent.change(screen.getByLabelText("Key finding e"), { target: { value: "Outreach by phone converts better" } });
    fireEvent.change(screen.getByLabelText("Implications e"), { target: { value: "Shift effort to phone first" } });
    fireEvent.change(screen.getByLabelText("Confidence e"), { target: { value: "medium" } });
    fireEvent.click(screen.getByText("Save learning"));
    await waitFor(() => expect(posts.some((p) => p.url.endsWith("/e/learning"))).toBe(true));
    // proposal carries approvals + dependencies
    fireEvent.change(screen.getByLabelText("Hypothesis type"), { target: { value: "risk_mitigation" } });
    fireEvent.change(screen.getByLabelText("Who must approve (comma-separated, e.g. finance, legal)"), { target: { value: "finance, legal" } });
    fireEvent.change(screen.getByLabelText("What it is waiting on (comma-separated)"), { target: { value: "data pipeline" } });
    fireEvent.click(screen.getByText("Save as draft"));
    await waitFor(() => expect(posts.some((p) => p.url.endsWith("/experiments") && (p.body.plan as { hypothesis: { type: string } }).hypothesis.type === "risk_mitigation")).toBe(true));
    const proposal = posts.find((p) => p.url.endsWith("/experiments"))!.body.plan as { requiredApprovals: string[]; dependencies: string[] };
    expect(proposal.requiredApprovals).toEqual(["finance", "legal"]);
    expect(proposal.dependencies).toEqual(["data pipeline"]);
  });
});
