// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, cleanup, waitFor } from "@testing-library/react";
import { AutomationContextCard } from "@/components/owner/AutomationContextCard";

afterEach(() => { cleanup(); vi.restoreAllMocks(); });

describe("AutomationContextCard", () => {
  it("shows exactly the figures the server returned", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true, json: async () => ({ standingPolicies: { active: 2, expired: 1, revoked: 3, superseded: 4 }, delegation: { open: 5, stalled: 1, failed: 0, completed: 7 }, reassessment: { open: 2 }, ownerDecisionsRaised: 6, workload: { handledByOpsIQ: 9, decisionsRequested: 3, decisionsCompleted: 1, delegated: 8, delegatedCompleted: 7 } }) })));
    render(<AutomationContextCard />);
    await waitFor(() => expect(screen.getByText(/2 active · 1 expired · 3 revoked · 4 superseded/)).toBeTruthy());
    expect(screen.getByText(/5 open · 1 stalled · 0 failed · 7 completed/)).toBeTruthy();
    expect(screen.getByText(/OpsIQ handled 9/)).toBeTruthy();
  });
  it("says so when the context cannot be loaded, instead of showing zeros", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => ({ ok: false })));
    render(<AutomationContextCard />);
    await waitFor(() => expect(screen.getByRole("alert")).toBeTruthy());
  });
});
