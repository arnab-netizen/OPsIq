/** Owner SOP page — jsdom: renders the register and flags stale SOPs; no logic in the page. */
import { describe, it, expect, vi, afterEach } from "vitest";
import { render, cleanup, waitFor, screen } from "@testing-library/react";
import SopPage from "@/app/(authenticated)/owner/sop/page";

afterEach(() => { cleanup(); vi.restoreAllMocks(); });

describe("SopPage", () => {
  it("shows a stale approved SOP with the review-due flag", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ sopDocuments: [{ id: "s1", process: "opening", role: null, steps: ["a", "b"], proofRequirements: ["photo"], version: 2, status: "approved", reviewDate: "2020-01-01T00:00:00.000Z", stale: true }] }), { status: 200 })));
    render(<SopPage />);
    await waitFor(() => expect(screen.getByText("Review due")).toBeTruthy());
    expect(screen.getByText(/2 steps/)).toBeTruthy();
  });
  it("shows an empty state", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ sopDocuments: [] }), { status: 200 })));
    render(<SopPage />);
    await waitFor(() => expect(screen.getByText("No SOPs yet")).toBeTruthy());
  });
});
