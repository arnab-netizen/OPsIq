/**
 * A-06 for /owner/procurement: previous-business purchase orders are never shown while the selected business loads or
 * fails, an error from one business is not shown under another, and an open PO form stays bound to the business it was opened for.
 */
import { describe, it, expect, vi, afterEach, beforeEach } from "vitest";
import { render, cleanup, fireEvent, waitFor, screen, act } from "@testing-library/react";
import ProcurementPage from "@/app/(authenticated)/owner/procurement/page";
import { ActiveBusinessProvider } from "@/context/active-business-context";

const A = { id: "biz-a", name: "Alpha Plumbing" };
const B = { id: "biz-b", name: "Bravo Bakery" };
const po = (id: string, poNumber: string) => ({ id, poNumber, vendorName: "V", status: "DRAFT", totalAmount: "10", currency: "USD" });

type Pending = { url: string; resolve: (r: Response) => void };
let pending: Pending[];
let writes: Array<{ url: string; method: string; body: Record<string, unknown> }>;

const json = (status: number, body: unknown) => ({ ok: status < 400, status, json: async () => body }) as Response;

beforeEach(() => {
  pending = []; writes = []; window.sessionStorage.clear(); window.localStorage.clear();
  vi.stubGlobal("fetch", vi.fn((input: string | URL, init?: RequestInit) => {
    const url = String(input); const method = (init?.method ?? "GET").toUpperCase();
    if (url.includes("/api/owner/businesses")) return Promise.resolve(json(200, { businesses: [A, B] }));
    if (url.includes("/api/owner/procurement/purchase-orders") && method === "GET") return new Promise<Response>((resolve) => pending.push({ url, resolve }));
    if (method !== "GET") { writes.push({ url, method, body: JSON.parse(String(init?.body ?? "{}")) }); return Promise.resolve(json(200, { id: "x" })); }
    return Promise.resolve(json(404, { error: "nf" }));
  }));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const reqFor = (id: string) => pending.filter((p) => p.url.includes(`businessId=${id}`));
const mount = () => render(<ActiveBusinessProvider><ProcurementPage /></ActiveBusinessProvider>);
const switchTo = async (id: string) => { const sel = await screen.findByTestId("business-context-selector"); fireEvent.change(sel, { target: { value: id } }); };

describe("procurement business-switch integrity (A-06)", () => {
  it("while B loads, A's items are not on screen at any point; B's items appear on arrival", async () => {
    mount();
    await waitFor(() => expect(reqFor(A.id).length).toBe(1));
    await act(async () => reqFor(A.id)[0].resolve(json(200, { orders: [po("a1", "PO-ALPHA")] })));
    await screen.findByText("PO-ALPHA");
    const seen: string[] = [];
    const obs = new MutationObserver(() => seen.push(document.body.textContent ?? ""));
    obs.observe(document.body, { childList: true, subtree: true, characterData: true });
    await switchTo(B.id);
    await waitFor(() => expect(reqFor(B.id).length).toBe(1));
    expect(screen.queryByText("PO-ALPHA")).toBeNull();
    expect(screen.getByText("Loading purchase orders…")).toBeTruthy();
    await act(async () => reqFor(B.id)[0].resolve(json(200, { orders: [po("b1", "PO-BRAVO")] })));
    await screen.findByText("PO-BRAVO");
    obs.disconnect();
    expect(seen.filter((t) => t.includes("PO-ALPHA") && t.includes("Bravo")).length).toBe(0);
  });

  it("when B fails, an error with a retry is shown and A's items never return; retry recovers", async () => {
    mount();
    await waitFor(() => expect(reqFor(A.id).length).toBe(1));
    await act(async () => reqFor(A.id)[0].resolve(json(200, { orders: [po("a1", "PO-ALPHA")] })));
    await screen.findByText("PO-ALPHA");
    await switchTo(B.id);
    await waitFor(() => expect(reqFor(B.id).length).toBe(1));
    await act(async () => reqFor(B.id)[0].resolve(json(500, { error: "down" })));
    await screen.findByRole("alert");
    expect(screen.queryByText("PO-ALPHA")).toBeNull();
    expect(screen.queryByText("No purchase orders yet")).toBeNull(); // an error is not an empty business
    fireEvent.click(screen.getByText("Try again"));
    await waitFor(() => expect(reqFor(B.id).length).toBe(2));
    await act(async () => reqFor(B.id)[1].resolve(json(200, { orders: [po("b1", "PO-BRAVO")] })));
    await screen.findByText("PO-BRAVO");
  });

  it("a PO form opened for A and created after switching to B is written to A, never B, and says so", async () => {
    mount();
    await waitFor(() => expect(reqFor(A.id).length).toBe(1));
    await act(async () => reqFor(A.id)[0].resolve(json(200, { orders: [po("a1", "PO-ALPHA")] })));
    await screen.findByText("PO-ALPHA");
    fireEvent.click(screen.getByText("+ New PO", { selector: "button" }));
    await screen.findByText("New Purchase Order");
    fireEvent.change(screen.getByLabelText("PO number"), { target: { value: "PO-DRAFT-1" } });
    await switchTo(B.id);
    await screen.findByText(/not the business now selected/);
    expect(screen.getByRole("status").textContent).toContain(A.name);
    fireEvent.click(screen.getByText("Create PO"));
    await waitFor(() => expect(writes.length).toBe(1));
    expect(writes[0].body.businessId).toBe(A.id);
    expect(writes[0].body.poNumber).toBe("PO-DRAFT-1");
  });

  it("an error raised under A is not shown once B is selected", async () => {
    mount();
    await waitFor(() => expect(reqFor(A.id).length).toBe(1));
    await act(async () => reqFor(A.id)[0].resolve(json(500, { error: "down" })));
    await screen.findByRole("alert");
    await switchTo(B.id);
    await waitFor(() => expect(reqFor(B.id).length).toBe(1));
    expect(screen.queryByRole("alert")).toBeNull();
  });
});
