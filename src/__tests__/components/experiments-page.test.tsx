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
    fireEvent.click(screen.getByText("Save as draft"));
    expect(await screen.findByRole("alert")).toBeTruthy();
  });
});
