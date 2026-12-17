import { describe, it, expect, vi, afterEach } from "vitest";
import { render, cleanup, screen, fireEvent, waitFor } from "@testing-library/react";
import { SessionList } from "@/components/account/SessionList";

const rows = [
  { id: "a", createdAt: "2026-12-12T10:00:00Z", expiresAt: "2026-12-19T10:00:00Z", ipAddress: "203.0.113.5", userAgent: "Firefox", current: true },
  { id: "b", createdAt: "2026-12-11T10:00:00Z", expiresAt: "2026-12-18T10:00:00Z", ipAddress: null, userAgent: null, current: false },
];
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });
const res = (data: unknown, status = 200) => ({ ok: status < 400, status, json: async () => data }) as unknown as Response;

describe("SessionList", () => {
  it("lists devices, marks this one, and ends another device through the server", async () => {
    const calls: string[] = [];
    vi.stubGlobal("fetch", vi.fn(async (u: string, i?: RequestInit) => { calls.push(`${i?.method ?? "GET"} ${u}`); return res(i?.method === "DELETE" ? { revoked: true } : { sessions: rows }); }));
    render(<SessionList />);
    await screen.findAllByTestId("session-item");
    expect(screen.getByText(/This device/)).toBeTruthy();
    expect(screen.getByText(/Unknown device/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Sign out" }));
    await waitFor(() => expect(calls).toContain("DELETE /api/auth/sessions/b"));
  });
  it("shows an error when revoke fails and does not claim success", async () => {
    vi.stubGlobal("fetch", vi.fn(async (_u: string, i?: RequestInit) => (i?.method === "DELETE" ? res({}, 500) : res({ sessions: rows }))));
    render(<SessionList />);
    await screen.findAllByTestId("session-item");
    fireEvent.click(screen.getByRole("button", { name: "Sign out" }));
    await waitFor(() => expect(screen.getByTestId("session-error")).toBeTruthy());
  });
});
