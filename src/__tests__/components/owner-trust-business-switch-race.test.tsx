/**
 * Evidence & Trust page: a late overview response for business A must never re-anchor the shared
 * ActiveBusinessContext back to A after the owner has switched to B.
 *
 * Class: stale load continuation calls the context-level `setActiveBusinessId(data.selectedBusinessId)`.
 * Remounting the page body per business (withBusinessScopeReset) discards component state but does NOT
 * neutralise a context-level setter called from an old instance's continuation. The sibling pages
 * (sales, finance, operations, execution) already guard this with a load generation; trust did not.
 */
import { describe, it, expect, vi, afterEach, beforeEach } from "vitest";
import { render, cleanup, waitFor, screen, fireEvent, act } from "@testing-library/react";
import OwnerTrustPage from "@/app/(authenticated)/owner/trust/page";
import { ActiveBusinessProvider, useActiveBusiness } from "@/context/active-business-context";

const BIZ_A = { id: "11111111-1111-4111-8111-111111111111", name: "ZZ-TEST-FIELD-SERVICE", currency: "USD" };
const BIZ_B = { id: "22222222-2222-4222-8222-222222222222", name: "Trinity Services", currency: "USD" };

function ok(data: unknown): Response {
  return { ok: true, status: 200, json: async () => data } as Response;
}

function overview(businessId: string) {
  return { businesses: [BIZ_A, BIZ_B], selectedBusinessId: businessId, cycles: [] };
}

function Harness() {
  const { activeBusinessId, setActiveBusinessId } = useActiveBusiness();
  return (
    <div>
      <span data-testid="active-business">{activeBusinessId ?? "none"}</span>
      <button data-testid="switch-to-b" onClick={() => setActiveBusinessId(BIZ_B.id)}>switch to B</button>
    </div>
  );
}

interface Pending { businessId: string; resolve: (d: unknown) => void; reject: (e: unknown) => void }
let overviewCalls: Pending[];

function installFetchMock() {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string | URL) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.includes("/api/owner/businesses")) return ok({ businesses: [BIZ_A, BIZ_B] });
      if (url.includes("/api/owner/trust/cycles")) {
        const businessId = new URL(url, "https://example.com").searchParams.get("businessId") ?? "";
        return new Promise<Response>((resolve, reject) => {
          overviewCalls.push({ businessId, resolve: (d) => resolve(ok(d)), reject });
        });
      }
      return ok({});
    })
  );
}

async function flush() {
  await act(async () => { for (let i = 0; i < 8; i++) await Promise.resolve(); });
}

async function waitForOverview(businessId: string): Promise<Pending> {
  await waitFor(() => expect(overviewCalls.some((c) => c.businessId === businessId)).toBe(true), { timeout: 3000 });
  return overviewCalls.find((c) => c.businessId === businessId)!;
}

beforeEach(() => {
  overviewCalls = [];
  installFetchMock();
  window.sessionStorage.clear();
  window.localStorage.clear();
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

function renderPage() {
  return render(
    <ActiveBusinessProvider>
      <Harness />
      <OwnerTrustPage />
    </ActiveBusinessProvider>
  );
}

describe("Evidence & Trust — stale overview must not re-anchor the active business", () => {
  it("a late response for A, arriving after the owner switched to B and B loaded, leaves B active", async () => {
    renderPage();
    const callA = await waitForOverview(BIZ_A.id);
    await waitFor(() => expect(screen.getByTestId("active-business").textContent).toBe(BIZ_A.id));

    fireEvent.click(screen.getByTestId("switch-to-b"));
    const callB = await waitForOverview(BIZ_B.id);
    await act(async () => { callB.resolve(overview(BIZ_B.id)); });
    await flush();
    expect(screen.getByTestId("active-business").textContent).toBe(BIZ_B.id);

    // The old A request finally answers.
    await act(async () => { callA.resolve(overview(BIZ_A.id)); });
    await flush();

    expect(screen.getByTestId("active-business").textContent).toBe(BIZ_B.id);
    // The stale continuation must not cause a reload for A either.
    expect(overviewCalls.filter((c) => c.businessId === BIZ_A.id)).toHaveLength(1);
  });

  it("a late response for A that arrives BEFORE B resolves also must not move the active business off B", async () => {
    renderPage();
    const callA = await waitForOverview(BIZ_A.id);
    fireEvent.click(screen.getByTestId("switch-to-b"));
    await waitForOverview(BIZ_B.id);

    await act(async () => { callA.resolve(overview(BIZ_A.id)); });
    await flush();

    expect(screen.getByTestId("active-business").textContent).toBe(BIZ_B.id);
  });

  it("control: with no switch, the response for the active business keeps it anchored (the guard does not over-block)", async () => {
    renderPage();
    const callA = await waitForOverview(BIZ_A.id);
    await act(async () => { callA.resolve(overview(BIZ_A.id)); });
    await flush();
    expect(screen.getByTestId("active-business").textContent).toBe(BIZ_A.id);
  });
});
