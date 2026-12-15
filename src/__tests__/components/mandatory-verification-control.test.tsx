import { describe, it, expect, afterEach, vi } from "vitest";
import { render, cleanup, screen, fireEvent, waitFor } from "@testing-library/react";
import { MandatoryVerificationControl } from "@/components/owner/finance/MandatoryVerificationControl";

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });
const res = (body: unknown, status = 200) => ({ ok: status < 300, status, json: async () => body });

describe("MandatoryVerificationControl", () => {
  it("shows 'Not required' when the policy is unprovisioned and PATCHes hardBlock with an idempotency key", async () => {
    const f = vi.fn()
      .mockResolvedValueOnce(res({ policies: [], available: [] }))
      .mockResolvedValueOnce(res({ policy: {} }))
      .mockResolvedValueOnce(res({ policies: [{ policyKey: "finance_independent_verification_required", hardBlock: true, isActive: true }] }));
    vi.stubGlobal("fetch", f);
    render(<MandatoryVerificationControl />);
    await screen.findByText("Not required");
    fireEvent.click(screen.getByRole("button", { name: /Require independent verification/ }));
    await screen.findByText("Required");
    const [url, init] = f.mock.calls[1] as [string, RequestInit];
    expect(url).toBe("/api/owner/policies/finance_independent_verification_required");
    expect(init.method).toBe("PATCH");
    expect(JSON.parse(init.body as string)).toEqual({ hardBlock: true, isActive: true });
    expect(new Headers(init.headers).get("idempotency-key")).toBeTruthy();
  });

  it("surfaces a server refusal (no permission) and stays 'Not required'", async () => {
    vi.stubGlobal("fetch", vi.fn()
      .mockResolvedValueOnce(res({ policies: [] }))
      .mockResolvedValueOnce(res({ error: "Forbidden" }, 403)));
    render(<MandatoryVerificationControl />);
    await screen.findByText("Not required");
    fireEvent.click(screen.getByRole("button", { name: /Require independent verification/ }));
    await waitFor(() => expect(screen.getByRole("alert").textContent).toBe("You don't have permission to do this."));
    expect(screen.getByText("Not required")).toBeTruthy();
  });

  it("renders nothing when the policy list is unavailable", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(res({}, 403)));
    const { container } = render(<MandatoryVerificationControl />);
    await waitFor(() => expect(container.innerHTML).toBe(""));
  });
});
