import { describe, it, expect, afterEach, vi } from "vitest";
import { render, screen, cleanup, waitFor } from "@testing-library/react";
import LoginPage from "@/app/login/page";

afterEach(() => { cleanup(); window.history.replaceState(null, "", "/"); vi.restoreAllMocks(); });

describe("login page — SSO second-factor hand-off", () => {
  it("opens the second-factor step from the URL fragment and strips it", async () => {
    window.history.replaceState(null, "", "/login#mfa=chal-123&totp=1&passkey=0");
    render(<LoginPage />);
    await waitFor(() => expect(screen.getByRole("button", { name: "Verify" })).toBeTruthy());
    expect(window.location.hash).toBe("");
  });
});
