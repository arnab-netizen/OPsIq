import { describe, it, expect, afterEach, vi } from "vitest";
import { render, screen, cleanup } from "@testing-library/react";
import { OwnerWorkloadCard } from "@/components/owner/OwnerWorkloadCard";

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });
const win = (o: number, h: number, d: number, c: number) => ({ decisionsRequested: o, decisionsCompleted: 0, handledByOpsIQ: h, activityVolume: o + h, delegated: d, delegatedCompleted: c });

describe("OwnerWorkloadCard", () => {
  it("shows counted figures and the change; says so when history is insufficient", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ windowDays: 7, current: win(2, 6, 1, 1), previous: win(5, 0, 0, 0), decisionsRequestedChange: -3, ownerShareChange: -0.5 }), { status: 200 })));
    render(<OwnerWorkloadCard />);
    expect(await screen.findByText(/smaller share of this week/)).toBeTruthy();
    cleanup();
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ windowDays: 7, current: win(0, 0, 0, 0), previous: win(0, 0, 0, 0), decisionsRequestedChange: null, ownerShareChange: null }), { status: 200 })));
    render(<OwnerWorkloadCard />);
    expect(await screen.findByText(/Not enough recorded history/)).toBeTruthy();
  });
  it("renders nothing when the measure is unavailable", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("{}", { status: 403 })));
    const { container } = render(<OwnerWorkloadCard />);
    await new Promise((r) => setTimeout(r, 20));
    expect(container.textContent).toBe("");
  });
});
