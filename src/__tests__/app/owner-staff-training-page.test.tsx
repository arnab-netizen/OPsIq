/** Owner Staff Training page — jsdom: shows the recheck-due flag and proven skills; no logic in the page. */
import { describe, it, expect, vi, afterEach } from "vitest";
import { render, cleanup, waitFor, screen } from "@testing-library/react";
import StaffTrainingPage from "@/app/(authenticated)/owner/staff-training/page";

afterEach(() => { cleanup(); vi.restoreAllMocks(); });

describe("StaffTrainingPage", () => {
  it("shows recheck due and a proven skill", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({
      recommendations: [{ id: "r1", staffRef: "emp-1", reasonCode: "repeated_error", processAffected: "closing", metric: "rejections", expectedImprovement: "fewer", status: "completed", recheckDate: "2020-01-01T00:00:00.000Z", recheckDue: true }],
      skills: [{ id: "s1", staffRef: "emp-1", skill: "till", proven: true, equipmentAuthorized: false }],
    }), { status: 200 })));
    render(<StaffTrainingPage />);
    await waitFor(() => expect(screen.getByText("Recheck due")).toBeTruthy());
    expect(screen.getByText(/till · proven/)).toBeTruthy();
  });
  it("shows an empty state", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ recommendations: [], skills: [] }), { status: 200 })));
    render(<StaffTrainingPage />);
    await waitFor(() => expect(screen.getByText("No training recorded")).toBeTruthy());
  });
});
