/**
 * A-06 stale-mutation-intent race on recovery, marketing and cashflow: a diagnosis started for business A that completes after the
 * owner moved to B must NOT reload A's dashboard over B's (the post-mutation reload used the click-time business and won the
 * request-sequence race). Sales, operations, finance and execution already close this with activeBusinessIdRef.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, cleanup, screen, fireEvent, waitFor, act } from "@testing-library/react";
import { ActiveBusinessProvider } from "@/context/active-business-context";
import OwnerRecoveryPage from "@/app/(authenticated)/owner/recovery/page";
import OwnerMarketingPage from "@/app/(authenticated)/owner/marketing/page";
import OwnerCashflowPage from "@/app/(authenticated)/owner/cashflow/page";
import { BIZ_A, BIZ_B, jsonResponse, seedActiveBusiness } from "../owner-error-banner-a11y-fixtures";

const PAGES = [
  { name: "recovery", Page: OwnerRecoveryPage, dash: "/api/owner/recovery/dashboard", button: "Run diagnosis cycle" },
  { name: "marketing", Page: OwnerMarketingPage, dash: "/api/owner/marketing/dashboard", button: "Run marketing diagnosis" },
  { name: "cashflow", Page: OwnerCashflowPage, dash: "/api/owner/cashflow/dashboard", button: "Run cashflow diagnosis" },
] as const;

let dashCalls: string[];
beforeEach(() => { dashCalls = []; window.sessionStorage.clear(); window.localStorage.clear(); seedActiveBusiness(BIZ_A.id); });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe.each(PAGES)("post-mutation reload targets only the current business: $name", ({ Page, dash, button }) => {
  it("A's diagnosis finishing after the switch to B triggers no reload of A", async () => {
    let finishPost: (r: Response) => void = () => undefined;
    vi.stubGlobal("fetch", vi.fn((input: string | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input.toString();
      const method = (init?.method ?? "GET").toUpperCase();
      if (url === "/api/owner/businesses") return Promise.resolve(jsonResponse({ businesses: [BIZ_A, BIZ_B] }));
      if (url.startsWith(dash)) {
        const id = new URL(url, "http://t.local").searchParams.get("businessId") ?? BIZ_A.id;
        dashCalls.push(id);
        return Promise.resolve(jsonResponse({ businesses: [BIZ_A, BIZ_B], selectedBusinessId: id, hasData: false, latestSnapshot: { id: `s-${id}` }, missingCriticalData: [] }));
      }
      if (method !== "GET") return new Promise<Response>((resolve) => { finishPost = resolve; });
      return Promise.resolve(jsonResponse({}));
    }));
    render(<ActiveBusinessProvider><Page /></ActiveBusinessProvider>);
    fireEvent.click(await screen.findByText(button));
    const sel = await screen.findByTestId("business-context-selector");
    fireEvent.change(sel, { target: { value: BIZ_B.id } });
    await waitFor(() => expect(dashCalls.filter((c) => c === BIZ_B.id).length).toBeGreaterThanOrEqual(1));
    const aBefore = dashCalls.filter((c) => c === BIZ_A.id).length;
    await act(async () => finishPost(jsonResponse({ ok: true })));
    await act(async () => { await new Promise((r) => setTimeout(r, 50)); });
    expect(dashCalls.filter((c) => c === BIZ_A.id).length).toBe(aBefore);
    expect(dashCalls[dashCalls.length - 1]).toBe(BIZ_B.id);
  });
});
