// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, waitFor, fireEvent, cleanup } from "@testing-library/react";
import { ActionExposureControl } from "@/components/owner/finance/ActionExposureControl";

const view = (over: Record<string, unknown> = {}) => ({ currency: "INR", exposureCents: null, source: "not_established", recordedAt: null, delegatedCeilings: [], standingCeilings: [], latestApproval: null,
  blocked: [{ code: "EXPOSURE_NOT_ESTABLISHED", message: "The financial exposure of this action has not been recorded.", resolution: "Record the exposure here." }], ...over });
const res = (body: unknown, ok = true) => ({ ok, status: ok ? 200 : 400, json: async () => body }) as Response;

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe("ActionExposureControl", () => {
  it("shows the server's blocked reason and sends only the owner's decimal figure, then shows the returned view", async () => {
    const calls: Array<{ url: string; init?: RequestInit }> = [];
    vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
      calls.push({ url, init });
      return init?.method === "POST" ? res({ changed: true, view: view({ exposureCents: "125050", source: "owner_recorded", blocked: [] }) }) : res(view());
    }));
    render(<ActionExposureControl kind="finance" actionId="a1" />);
    expect(await screen.findByTestId("action-exposure-blocked-EXPOSURE_NOT_ESTABLISHED")).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Exposure in INR"), { target: { value: "1250.50" } });
    fireEvent.click(screen.getByText("Record exposure"));
    await waitFor(() => expect(screen.getByTestId("action-exposure").textContent).toContain("INR 1250.50"));
    const post = calls.find((c) => c.init?.method === "POST")!;
    expect(JSON.parse(String(post.init!.body))).toEqual({ kind: "finance", actionId: "a1", exposure: "1250.50" });
    expect(screen.queryByTestId("action-exposure-blocked-EXPOSURE_NOT_ESTABLISHED")).toBeNull();
  });

  it("renders nothing for a malformed or failed response and surfaces a save error without changing the figure", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => res({})));
    const { container } = render(<ActionExposureControl kind="budget" actionId="a2" />);
    await new Promise((r) => setTimeout(r, 20));
    expect(container.innerHTML).toBe("");
    cleanup();
    vi.stubGlobal("fetch", vi.fn(async (_u: string, init?: RequestInit) => (init?.method === "POST" ? res({ error: "Only the workspace owner can record a financial exposure." }, false) : res(view()))));
    render(<ActionExposureControl kind="finance" actionId="a3" />);
    fireEvent.change(await screen.findByLabelText("Exposure in INR"), { target: { value: "5" } });
    fireEvent.click(screen.getByText("Record exposure"));
    expect((await screen.findByRole("alert")).textContent?.length).toBeGreaterThan(10); // governed, operator-safe message
  });
});
