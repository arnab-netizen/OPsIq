/** Team invitations UI — presentation only: calls the server routes, shows honest delivery outcomes, hides for non-managers. */
import { describe, it, expect, vi, afterEach } from "vitest";
import { render, cleanup, screen, fireEvent, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { CapabilitiesProvider } from "@/context/capabilities-context";
import { CAPABILITIES } from "@/domain/constants/capabilities";
import { TeamInvitations } from "@/components/team/TeamInvitations";

const as = (caps: readonly string[], ui: ReactNode) => <CapabilitiesProvider capabilities={caps}>{ui}</CapabilitiesProvider>;
const json = (data: unknown, status = 200): Response => ({ ok: status < 400, status, json: async () => data } as unknown as Response);
const pending = { id: "i1", email: "a@b.co", role: "viewer", status: "PENDING", expiresAt: "2026-12-19T00:00:00Z", sendCount: 1 };

function stub(handler: (url: string, method: string, body: unknown) => Response) {
  const calls: { url: string; method: string; body: unknown }[] = [];
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    const c = { url: String(url), method: init?.method ?? "GET", body: init?.body ? JSON.parse(String(init.body)) : null };
    calls.push(c);
    return handler(c.url, c.method, c.body);
  }));
  return calls;
}
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe("TeamInvitations", () => {
  it("shows no form and makes no request without the onboard capability", () => {
    const calls = stub(() => json({}));
    render(as([CAPABILITIES.OWNER_VIEW], <TeamInvitations />));
    expect(screen.getByTestId("team-no-access")).toBeTruthy();
    expect(screen.queryByTestId("team-invite-form")).toBeNull();
    expect(calls).toHaveLength(0);
  });

  it("lists pending invitations and sends, reporting a missing email provider honestly", async () => {
    const calls = stub((url, method) => method === "POST" && url.endsWith("/invite") ? json({ emailOutcome: "NO_PROVIDER" }, 201) : json({ invitations: [pending] }));
    render(as([CAPABILITIES.OWNER_ONBOARD], <TeamInvitations />));
    await screen.findByTestId("team-pending-item");
    fireEvent.change(screen.getByLabelText(/Email address/), { target: { value: "new@x.co" } });
    fireEvent.click(screen.getByRole("button", { name: /Send invitation/ }));
    await waitFor(() => expect(screen.getByTestId("team-message").textContent).toMatch(/not configured, so nothing was sent/));
    expect(calls.find((c) => c.method === "POST")?.body).toEqual({ email: "new@x.co", role: "submitter" });
  });

  it("resends and revokes through the server routes and surfaces server errors", async () => {
    const calls = stub((url, method) => {
      if (method === "POST" && url.endsWith("/resend")) return json({ error: "Please wait before resending." }, 429);
      if (method === "DELETE") return json({ ok: true });
      return json({ invitations: [pending] });
    });
    render(as([CAPABILITIES.OWNER_ONBOARD], <TeamInvitations />));
    await screen.findByTestId("team-pending-item");
    fireEvent.click(screen.getByRole("button", { name: "Resend" }));
    await waitFor(() => expect(screen.getByRole("alert").textContent).toMatch(/wait before resending/));
    fireEvent.click(screen.getByRole("button", { name: "Revoke" }));
    await waitFor(() => expect(calls.some((c) => c.method === "DELETE" && c.url.endsWith("/invitations/i1"))).toBe(true));
  });
});
