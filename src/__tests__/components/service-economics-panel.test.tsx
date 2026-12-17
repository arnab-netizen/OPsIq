/**
 * ServiceEconomicsPanel — jsdom proof that the Finance surface lists server-computed margins, posts the owner's figures
 * (no client-side calculation) and shows an honest error when the server refuses.
 */
import { describe, it, expect, afterEach, vi } from "vitest";
import { render, screen, cleanup, fireEvent, waitFor } from "@testing-library/react";
import { ServiceEconomicsPanel } from "@/components/owner/finance/ServiceEconomicsPanel";

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const row = { serviceLine: "Installation", revenue: 1500, directCost: 1150, contributionMargin: 350, contributionMarginPct: 0.2333, profitPerLabourHour: 35, lossMaking: false };

describe("ServiceEconomicsPanel", () => {
  it("renders server-computed margins and flags a loss-making line", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify([row, { ...row, serviceLine: "Rush jobs", contributionMargin: -40, lossMaking: true }]), { status: 200 })));
    render(<ServiceEconomicsPanel businessId="b1" currency="INR" />);
    expect(await screen.findByText("Installation")).toBeTruthy();
    expect(screen.getAllByText("23%").length).toBe(2);
    expect(screen.getByText("Losing money")).toBeTruthy();
  });

  it("posts the entered figures to the server and reloads; a refusal shows an error", async () => {
    const calls: Array<{ url: string; method?: string; body?: string }> = [];
    let status = 201;
    vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
      calls.push({ url, method: init?.method, body: init?.body as string | undefined });
      if (init?.method === "POST") return new Response(JSON.stringify({}), { status });
      return new Response(JSON.stringify([]), { status: 200 });
    }));
    render(<ServiceEconomicsPanel businessId="b1" />);
    fireEvent.change(screen.getByLabelText("Service line"), { target: { value: "Repairs" } });
    fireEvent.change(screen.getByLabelText("Revenue"), { target: { value: "900" } });
    fireEvent.change(screen.getByLabelText("Labour cost"), { target: { value: "300" } });
    fireEvent.change(screen.getByLabelText("Rework cost"), { target: { value: "40" } });
    fireEvent.change(screen.getByLabelText("Refunds given"), { target: { value: "25" } });
    fireEvent.change(screen.getByLabelText("Machine hours (optional)"), { target: { value: "8" } });
    fireEvent.click(screen.getByText("Save service economics"));
    await waitFor(() => expect(calls.some((c) => c.method === "POST")).toBe(true));
    const post = calls.find((c) => c.method === "POST")!;
    expect(JSON.parse(post.body!)).toMatchObject({ businessId: "b1", serviceLine: "Repairs", orders: [{ revenue: 900, labourCost: 300, reworkCost: 40, refundCost: 25 }], usage: { machineHours: 8 } });
    // A successful save clears the form and then reloads; edits made before that finishes are wiped by the reset
    // (raced on a slow single-worker CI run). Wait for the reset and the reload before editing again.
    await waitFor(() => expect((screen.getByLabelText("Service line") as HTMLInputElement).value).toBe(""));
    await waitFor(() => expect(calls.filter((c) => c.method !== "POST").length).toBeGreaterThanOrEqual(2));
    status = 400;
    fireEvent.change(screen.getByLabelText("Service line"), { target: { value: "Repairs" } });
    fireEvent.change(screen.getByLabelText("Revenue"), { target: { value: "-5" } });
    // Save is disabled while the first save is still busy; wait for it to be enabled rather than racing it.
    await waitFor(() => expect((screen.getByText("Save service economics").closest("button") as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(screen.getByText("Save service economics"));
    expect(await screen.findByRole("alert")).toBeTruthy();
  });
});
