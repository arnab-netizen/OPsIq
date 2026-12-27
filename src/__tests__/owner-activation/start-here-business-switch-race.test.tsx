/**
 * Start Here "Analyze my business": if the owner switches business while the analysis for the
 * previous business is still running, that analysis's late success must not navigate the owner.
 *
 * Class: stale continuation firing a shared side effect (router.push) after the page body was
 * remounted for another business (withBusinessScopeReset). Same class as the trust re-anchor defect.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, cleanup, fireEvent, waitFor, screen, act } from "@testing-library/react";
import StartHerePage from "@/app/(authenticated)/owner/start-here/page";
import { ActiveBusinessProvider, useActiveBusiness } from "@/context/active-business-context";

const pushMock = vi.fn();
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: pushMock }) }));

const BIZ_A = { id: "11111111-1111-4111-8111-111111111111", name: "Acme Bakery", currency: "USD" };
const BIZ_B = { id: "22222222-2222-4222-8222-222222222222", name: "Trinity Services", currency: "USD" };
const REQUIREMENTS = { minimumRequired: ["revenue_sales", "expenses", "cash_debt"], recommended: [], optional: [] };
const json = (data: unknown) => ({ ok: true, status: 200, json: async () => data }) as Response;

interface PendingAnalyze { businessId: string; resolve: (d: unknown) => void }
let analyzeCalls: PendingAnalyze[];

function installFetchMock() {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input.toString();
      const method = (init?.method ?? "GET").toUpperCase();
      if (url.includes("/api/owner/businesses") && method === "GET" && !url.includes("/analyze")) {
        return json({ businesses: [BIZ_A, BIZ_B] });
      }
      if (url.includes("/api/owner/onboarding")) {
        return json({ found: true, canRunFirstDiagnosis: true, missingMinimum: [], requirements: REQUIREMENTS });
      }
      if (url.includes("/api/owner/process-execution")) return json({ tasks: [] });
      const m = url.match(/\/api\/owner\/businesses\/([^/]+)\/analyze$/);
      if (m && method === "POST") {
        return new Promise<Response>((resolve) => {
          analyzeCalls.push({ businessId: m[1]!, resolve: (d) => resolve(json(d)) });
        });
      }
      return json({});
    })
  );
}

function Switcher() {
  const { setActiveBusinessId } = useActiveBusiness();
  return <button data-testid="switch-to-b" onClick={() => setActiveBusinessId(BIZ_B.id)}>switch to B</button>;
}

async function flush() {
  await act(async () => { for (let i = 0; i < 8; i++) await Promise.resolve(); });
}

beforeEach(() => {
  analyzeCalls = [];
  pushMock.mockReset();
  installFetchMock();
  window.sessionStorage.clear();
  window.localStorage.clear();
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

function renderPage() {
  return render(
    <ActiveBusinessProvider>
      <Switcher />
      <StartHerePage />
    </ActiveBusinessProvider>
  );
}

async function startAnalyzeForA() {
  renderPage();
  const button = await screen.findByTestId("start-here-analyze-button");
  fireEvent.click(button);
  await waitFor(() => expect(analyzeCalls.some((c) => c.businessId === BIZ_A.id)).toBe(true), { timeout: 3000 });
  return analyzeCalls.find((c) => c.businessId === BIZ_A.id)!;
}

describe("Start Here — analyze continuation after a business switch", () => {
  it("control: with no switch, a successful analysis navigates to the cockpit once", async () => {
    const call = await startAnalyzeForA();
    await act(async () => { call.resolve({ analyzed: ["finance"], skipped: [], rateLimited: [], failed: [] }); });
    await flush();
    expect(pushMock).toHaveBeenCalledTimes(1);
    expect(pushMock).toHaveBeenCalledWith("/owner/cockpit");
  });

  it("a successful analysis for A that resolves after the owner switched to B must not navigate", async () => {
    const call = await startAnalyzeForA();
    fireEvent.click(screen.getByTestId("switch-to-b"));
    await flush();
    await act(async () => { call.resolve({ analyzed: ["finance"], skipped: [], rateLimited: [], failed: [] }); });
    await flush();
    expect(pushMock).not.toHaveBeenCalled();
  });
});
