/** Owner Equipment page — jsdom: renders state from the API and sends downtime changes through PATCH (no logic in the page). */
import { describe, it, expect, vi, afterEach } from "vitest";
import { render, cleanup, fireEvent, waitFor, screen } from "@testing-library/react";
import EquipmentPage from "@/app/(authenticated)/owner/equipment/page";

const ROW = { id: "eq-1", name: "Oven 1", equipmentType: "oven", status: "operational", downtimeState: "up", maintenanceDueAt: "2020-01-01T00:00:00.000Z", maintenanceOverdue: true, utilization: null };

afterEach(() => { cleanup(); vi.restoreAllMocks(); });

describe("EquipmentPage", () => {
  it("shows overdue maintenance and PATCHes downtime", async () => {
    const calls: Array<{ url: string; method?: string; body?: string }> = [];
    vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
      calls.push({ url, method: init?.method, body: init?.body as string | undefined });
      return new Response(JSON.stringify({ equipment: [ROW] }), { status: 200, headers: { "content-type": "application/json" } });
    }));
    render(<EquipmentPage />);
    await waitFor(() => expect(screen.getByText(/OVERDUE/)).toBeTruthy());
    fireEvent.click(screen.getByText("Mark down"));
    await waitFor(() => expect(calls.some((c) => c.method === "PATCH")).toBe(true));
    expect(JSON.parse(calls.find((c) => c.method === "PATCH")!.body!)).toEqual({ equipmentId: "eq-1", downtimeState: "down" });
  });
  it("shows an empty state when nothing is recorded", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ equipment: [] }), { status: 200 })));
    render(<EquipmentPage />);
    await waitFor(() => expect(screen.getByText("No equipment recorded")).toBeTruthy());
  });
});
