/**
 * A-06 mutation safety across the snapshot-entry owner pages (strategy, recovery, marketing, cashflow, execution, sales, operations):
 * a snapshot form opened for business A and submitted after the selector moved to B must be written to A (the business the person
 * started it in), never silently to B, and the form must say so; a form opened under B after the switch targets B.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, cleanup, screen, fireEvent, waitFor } from "@testing-library/react";
import { ActiveBusinessProvider } from "@/context/active-business-context";
import OwnerStrategyPage from "@/app/(authenticated)/owner/strategy/page";
import OwnerRecoveryPage from "@/app/(authenticated)/owner/recovery/page";
import OwnerMarketingPage from "@/app/(authenticated)/owner/marketing/page";
import OwnerCashflowPage from "@/app/(authenticated)/owner/cashflow/page";
import OwnerExecutionPage from "@/app/(authenticated)/owner/execution/page";
import OwnerSalesPage from "@/app/(authenticated)/owner/sales/page";
import OwnerOperationsPage from "@/app/(authenticated)/owner/operations/page";
import { BIZ_A, BIZ_B, jsonResponse, seedActiveBusiness } from "../owner-error-banner-a11y-fixtures";

const PAGES = [
  { name: "strategy", Page: OwnerStrategyPage, dash: "/api/owner/strategy/dashboard", write: "/api/owner/strategy/businesses", toggle: "+ Add scenario", submit: "Save scenario" },
  { name: "recovery", Page: OwnerRecoveryPage, dash: "/api/owner/recovery/dashboard", write: "/api/owner/recovery/businesses", toggle: "+ Add metric snapshot", submit: "Save snapshot" },
  { name: "marketing", Page: OwnerMarketingPage, dash: "/api/owner/marketing/dashboard", write: "/api/owner/marketing/businesses", toggle: "+ Add marketing snapshot", submit: "Save snapshot" },
  { name: "cashflow", Page: OwnerCashflowPage, dash: "/api/owner/cashflow/dashboard", write: "/api/owner/cashflow/businesses", toggle: "+ Add cashflow snapshot", submit: "Save snapshot" },
  { name: "execution", Page: OwnerExecutionPage, dash: "/api/owner/sop/dashboard", write: "/api/owner/sop/businesses", toggle: "+ Add execution snapshot", submit: "Save snapshot" },
  { name: "sales", Page: OwnerSalesPage, dash: "/api/owner/sales/dashboard", write: "/api/owner/sales/businesses", toggle: "+ Add sales snapshot", submit: "Save snapshot" },
  { name: "operations", Page: OwnerOperationsPage, dash: "/api/owner/operations/dashboard", write: "/api/owner/operations/businesses", toggle: "+ Add operations snapshot", submit: "Save snapshot" },
] as const;

let writes: Array<{ url: string; method: string }>;
beforeEach(() => { writes = []; window.sessionStorage.clear(); window.localStorage.clear(); seedActiveBusiness(BIZ_A.id); });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe.each(PAGES)("snapshot form binding: $name", ({ Page, dash, write, toggle, submit }) => {
  function install() {
    vi.stubGlobal("fetch", vi.fn(async (input: string | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input.toString();
      const method = (init?.method ?? "GET").toUpperCase();
      if (url === "/api/owner/businesses") return jsonResponse({ businesses: [BIZ_A, BIZ_B] });
      if (url.startsWith(dash)) {
        const id = new URL(url, "http://t.local").searchParams.get("businessId") ?? BIZ_A.id;
        return jsonResponse({ businesses: [BIZ_A, BIZ_B], selectedBusinessId: id, hasData: false, latestSnapshot: null, missingCriticalData: [] });
      }
      if (method !== "GET") { writes.push({ url, method }); return jsonResponse({ id: "x", snapshot: { id: "x" } }); }
      return jsonResponse({});
    }));
  }
  const mount = () => render(<ActiveBusinessProvider><Page /></ActiveBusinessProvider>);
  const switchTo = async (id: string) => { const sel = await screen.findByTestId("business-context-selector"); fireEvent.change(sel, { target: { value: id } }); };
  const submitForm = () => { const btn = screen.getByText(submit); fireEvent.submit(btn.closest("form") as HTMLFormElement); };

  it("opened for A, submitted after switching to B: written to A, with an explicit notice", async () => {
    install(); mount();
    fireEvent.click(await screen.findByText(toggle));
    await switchTo(BIZ_B.id);
    await screen.findByText(/not the business now selected/);
    expect(screen.getByRole("status").textContent).toContain(BIZ_A.name);
    submitForm();
    await waitFor(() => expect(writes.some((w) => w.url.includes("/snapshots"))).toBe(true));
    const w = writes.find((x) => x.url.includes("/snapshots"))!;
    expect(w.url).toContain(`${write}/${BIZ_A.id}/snapshots`);
    expect(w.url).not.toContain(BIZ_B.id);
  });

  it("opened after the switch, a form targets the business it was opened under (B)", async () => {
    install(); mount();
    await switchTo(BIZ_B.id);
    await waitFor(() => expect((screen.getByTestId("business-context-selector") as HTMLSelectElement).value).toBe(BIZ_B.id));
    fireEvent.click(await screen.findByText(toggle));
    expect(screen.queryByText(/not the business now selected/)).toBeNull();
    submitForm();
    await waitFor(() => expect(writes.some((w) => w.url.includes("/snapshots"))).toBe(true));
    expect(writes.find((x) => x.url.includes("/snapshots"))!.url).toContain(`${write}/${BIZ_B.id}/snapshots`);
  });
});
