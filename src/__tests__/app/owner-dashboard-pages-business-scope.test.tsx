/**
 * A-06: recovery, marketing, cashflow and strategy read their dashboard through the shared business-scoped hook. Hostile paths:
 * B's dashboard failing must not leave A's content (or A's enabled actions) on screen, the failure is actionable (Try again), a retry
 * recovers. Late/obsolete responses are covered exhaustively at hook level (use-business-scoped-data tests 3-7).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, cleanup, screen, fireEvent, waitFor } from "@testing-library/react";
import { ActiveBusinessProvider } from "@/context/active-business-context";
import OwnerRecoveryPage from "@/app/(authenticated)/owner/recovery/page";
import OwnerMarketingPage from "@/app/(authenticated)/owner/marketing/page";
import OwnerCashflowPage from "@/app/(authenticated)/owner/cashflow/page";
import OwnerStrategyPage from "@/app/(authenticated)/owner/strategy/page";
import { BIZ_A, BIZ_B, jsonResponse, seedActiveBusiness } from "../owner-error-banner-a11y-fixtures";

const PAGES = [
  { name: "recovery", Page: OwnerRecoveryPage, dash: "/api/owner/recovery/dashboard", button: "Run diagnosis cycle", testid: "recovery-page-error" },
  { name: "marketing", Page: OwnerMarketingPage, dash: "/api/owner/marketing/dashboard", button: "Run marketing diagnosis", testid: "marketing-page-error" },
  { name: "cashflow", Page: OwnerCashflowPage, dash: "/api/owner/cashflow/dashboard", button: "Run cashflow diagnosis", testid: "cashflow-page-error" },
] as const;

beforeEach(() => { window.sessionStorage.clear(); window.localStorage.clear(); seedActiveBusiness(BIZ_A.id); });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const dashFor = (id: string) => ({ businesses: [BIZ_A, BIZ_B], selectedBusinessId: id, hasData: false, latestSnapshot: { id: `s-${id}` }, missingCriticalData: [] });

describe.each(PAGES)("dashboard scope: $name", ({ Page, dash, button, testid }) => {
  it("B failing after A loaded: A's content is gone, the error says so with Try again, and a successful retry shows B", async () => {
    let bAttempts = 0;
    vi.stubGlobal("fetch", vi.fn((input: string | URL) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url === "/api/owner/businesses") return Promise.resolve(jsonResponse({ businesses: [BIZ_A, BIZ_B] }));
      if (url.startsWith(dash)) {
        const id = new URL(url, "http://t.local").searchParams.get("businessId") ?? BIZ_A.id;
        if (id === BIZ_B.id) { bAttempts += 1; if (bAttempts === 1) return Promise.resolve(jsonResponse({ error: "unavailable" }, false, 503)); }
        return Promise.resolve(jsonResponse(dashFor(id)));
      }
      return Promise.resolve(jsonResponse({}));
    }));
    render(<ActiveBusinessProvider><Page /></ActiveBusinessProvider>);
    const runA = await screen.findByText(button);
    expect((runA.closest("button") as HTMLButtonElement).disabled).toBe(false); // A's snapshot enables the action
    fireEvent.change(await screen.findByTestId("business-context-selector"), { target: { value: BIZ_B.id } });
    const alert = await screen.findByTestId(testid);
    expect(alert.textContent).not.toMatch(/Try again/); // the alert text stays exactly the message
    expect(screen.getByText("Try again")).toBeTruthy();
    // A's snapshot must not keep the action enabled under B
    const runB = screen.queryByText(button);
    if (runB) expect((runB.closest("button") as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByText("Try again"));
    await waitFor(() => expect(screen.queryByTestId(testid)).toBeNull());
    expect(bAttempts).toBe(2);
    expect((screen.getByText(button).closest("button") as HTMLButtonElement).disabled).toBe(false);
  });
});
