import { describe, it, expect, vi, afterEach } from "vitest";
import { render, cleanup, screen, fireEvent, waitFor } from "@testing-library/react";
import { TwoStepSettings } from "@/components/account/TwoStepSettings";
import { MfaChallengeForm } from "@/components/auth/MfaChallengeForm";

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });
const res = (data: unknown, status = 200) => ({ ok: status < 400, status, json: async () => data }) as unknown as Response;

describe("two-step UI", () => {
  it("enrol: shows the key, requires a code, shows recovery codes once", async () => {
    const calls: string[] = [];
    vi.stubGlobal("fetch", vi.fn(async (u: string) => { calls.push(u); return u.endsWith("enroll") ? res({ secret: "ABCDEF", otpauthUri: "otpauth://x" }) : res({ recoveryCodes: ["aaaa111111", "bbbb222222"] }); }));
    render(<TwoStepSettings />);
    fireEvent.click(screen.getByRole("button", { name: "Turn on" }));
    expect((await screen.findByTestId("twostep-secret")).textContent).toBe("ABCDEF");
    expect((screen.getByRole("button", { name: /Confirm/ }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(screen.getByLabelText(/6-digit code/), { target: { value: "123456" } });
    fireEvent.click(screen.getByRole("button", { name: /Confirm/ }));
    expect((await screen.findByTestId("twostep-recovery")).textContent).toContain("aaaa111111");
    expect(screen.queryByTestId("twostep-secret")).toBeNull(); // secret no longer displayed
    expect(calls).toEqual(["/api/auth/mfa/enroll", "/api/auth/mfa/confirm"]);
  });
  it("sign-in challenge: server errors are shown and success calls onDone", async () => {
    const onDone = vi.fn();
    const f = vi.fn(async () => res({ error: "That code is not valid. Check the code and try again." }, 400));
    vi.stubGlobal("fetch", f);
    render(<MfaChallengeForm challenge={"a".repeat(64)} onDone={onDone} />);
    fireEvent.change(screen.getByLabelText("Code"), { target: { value: "000000" } });
    fireEvent.click(screen.getByRole("button", { name: "Verify" }));
    await waitFor(() => expect(screen.getByTestId("mfa-error").textContent).toMatch(/not valid/));
    expect(onDone).not.toHaveBeenCalled();
    f.mockImplementation(async () => res({ success: true }));
    fireEvent.click(screen.getByRole("button", { name: "Verify" }));
    await waitFor(() => expect(onDone).toHaveBeenCalled());
  });
});
