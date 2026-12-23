/**
 * A-06: recovery, marketing, cashflow (shared hook) and sales, operations, execution, finance (render-time business gate) never show a dashboard for a business other than the selected one. Hostile paths:
 * B's dashboard failing must not leave A's content (or A's enabled actions) on screen, the failure is actionable (Try again), a retry
 * recovers. Late/obsolete responses are covered exhaustively at hook level (use-business-scoped-data tests 3-7).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, cleanup, screen, fireEvent, waitFor } from "@testing-library/react";
import { ActiveBusinessProvider } from "@/context/active-business-context";
import OwnerRecoveryPage from "@/app/(authenticated)/owner/recovery/page";
import OwnerMarketingPage from "@/app/(authenticated)/owner/marketing/page";
import OwnerCashflowPage from "@/app/(authenticated)/owner/cashflow/page";
import OwnerSalesPage from "@/app/(authenticated)/owner/sales/page";
import OwnerOperationsPage from "@/app/(authenticated)/owner/operations/page";
import OwnerExecutionPage from "@/app/(authenticated)/owner/execution/page";
import OwnerFinancePage from "@/app/(authenticated)/owner/finance/page";
import { BIZ_A, BIZ_B, jsonResponse, seedActiveBusiness } from "../owner-error-banner-a11y-fixtures";

const PAGES = [
  { name: "recovery", Page: OwnerRecoveryPage, dash: "/api/owner/recovery/dashboard", button: "Run diagnosis cycle", testid: "recovery-page-error" },
  { name: "marketing", Page: OwnerMarketingPage, dash: "/api/owner/marketing/dashboard", button: "Run marketing diagnosis", testid: "marketing-page-error" },
  { name: "cashflow", Page: OwnerCashflowPage, dash: "/api/owner/cashflow/dashboard", button: "Run cashflow diagnosis", testid: "cashflow-page-error" },
  { name: "sales", Page: OwnerSalesPage, dash: "/api/owner/sales/dashboard", button: "Run sales diagnosis", testid: "sales-page-error" },
  { name: "operations", Page: OwnerOperationsPage, dash: "/api/owner/operations/dashboard", button: "Run operations diagnosis", testid: "operations-page-error" },
  { name: "execution", Page: OwnerExecutionPage, dash: "/api/owner/sop/dashboard", button: "Run execution diagnosis", testid: "execution-page-error" },
  { name: "finance", Page: OwnerFinancePage, dash: "/api/owner/finance/dashboard", button: "", testid: "finance-page-error" },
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
    // (finance gates its diagnosis button behind first-read state this fixture does not model: it is checked via the selector instead)
    if (button) expect(((await screen.findByText(button)).closest("button") as HTMLButtonElement).disabled).toBe(false); // A's snapshot enables the action
    else await screen.findByTestId("business-context-selector");
    fireEvent.change(await screen.findByTestId("business-context-selector"), { target: { value: BIZ_B.id } });
    const alert = await screen.findByTestId(testid);
    expect(alert.textContent).not.toMatch(/Try again/); // the alert text stays exactly the message
    expect(screen.getByText("Try again")).toBeTruthy();
    // A's snapshot must not keep the action enabled under B
    const runB = button ? screen.queryByText(button) : null;
    if (runB) expect((runB.closest("button") as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByText("Try again"));
    await waitFor(() => expect(screen.queryByTestId(testid)).toBeNull());
    expect(bAttempts).toBe(2);
    if (button) expect((screen.getByText(button).closest("button") as HTMLButtonElement).disabled).toBe(false);
    else expect(screen.getByTestId("business-context-selector")).toBeTruthy();
  });
});
