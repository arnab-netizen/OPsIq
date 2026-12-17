import { describe, it, expect, vi, afterEach } from "vitest";
import { render, cleanup, screen, fireEvent, waitFor } from "@testing-library/react";

const start = vi.hoisted(() => ({ reg: vi.fn(), auth: vi.fn() }));
vi.mock("@simplewebauthn/browser", () => ({ startRegistration: start.reg, startAuthentication: start.auth }));

import { PasskeySettings } from "@/components/account/PasskeySettings";
import { MfaChallengeForm } from "@/components/auth/MfaChallengeForm";

const res = (data: unknown, status = 200) => ({ ok: status < 400, status, json: async () => data }) as unknown as Response;
afterEach(() => { cleanup(); vi.unstubAllGlobals(); start.reg.mockReset(); start.auth.mockReset(); });

describe("PasskeySettings", () => {
  it("adds a passkey through the server ceremony and removes one; shows the server's refusal", async () => {
    const calls: string[] = [];
    start.reg.mockResolvedValue({ id: "cred" });
    vi.stubGlobal("fetch", vi.fn(async (u: string, i?: RequestInit) => {
      calls.push(`${i?.method ?? "GET"} ${u}`);
      if (u.endsWith("/register/options")) return res({ challenge: "c" });
      if (u.endsWith("/register/verify")) return res({ error: "That passkey is already registered." }, 409);
      return res({ passkeys: [{ id: "p1", name: "Laptop", createdAt: "2026-12-01T00:00:00Z", lastUsedAt: null }] });
    }));
    render(<PasskeySettings />);
    await screen.findByTestId("passkey-item");
    fireEvent.click(screen.getByRole("button", { name: "Add a passkey" }));
    await waitFor(() => expect(screen.getByTestId("passkey-error").textContent).toMatch(/already registered/));
    expect(calls).toContain("POST /api/auth/passkeys/register/options");
    fireEvent.click(screen.getByRole("button", { name: "Remove" }));
    await waitFor(() => expect(calls).toContain("DELETE /api/auth/passkeys/p1"));
  });
});

describe("MfaChallengeForm with passkeys", () => {
  it("a passkey-only account sees only the passkey button, which runs options -> browser ceremony -> verify", async () => {
    const calls: string[] = [];
    start.auth.mockResolvedValue({ id: "cred", response: {} });
    vi.stubGlobal("fetch", vi.fn(async (u: string) => { calls.push(u); return res(u.endsWith("/options") ? { challenge: "c" } : { success: true }); }));
    const done = vi.fn();
    render(<MfaChallengeForm challenge={"a".repeat(64)} methods={{ totp: false, passkey: true }} onDone={done} />);
    expect(screen.queryByLabelText("Code")).toBeNull();
    fireEvent.click(screen.getByTestId("mfa-passkey-button"));
    await waitFor(() => expect(done).toHaveBeenCalled());
    expect(calls).toEqual(["/api/auth/mfa/passkey/options", "/api/auth/mfa/passkey/verify"]);
  });
  it("a cancelled ceremony shows a gentle message and does not sign in", async () => {
    start.auth.mockRejectedValue(Object.assign(new Error("x"), { name: "NotAllowedError" }));
    vi.stubGlobal("fetch", vi.fn(async () => res({ challenge: "c" })));
    const done = vi.fn();
    render(<MfaChallengeForm challenge={"a".repeat(64)} methods={{ totp: true, passkey: true }} onDone={done} />);
    fireEvent.click(screen.getByTestId("mfa-passkey-button"));
    await waitFor(() => expect(screen.getByTestId("mfa-error").textContent).toMatch(/not used/));
    expect(done).not.toHaveBeenCalled();
  });
});
