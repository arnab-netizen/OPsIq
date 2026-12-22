/**
 * A-06 for /owner/marketing/campaigns: previous-business campaigns are never shown while the selected business loads or
 * fails, an error from one business is not shown under another, and an open campaign form stays bound to the business it was opened for.
 */
import { describe, it, expect, vi, afterEach, beforeEach } from "vitest";
import { render, cleanup, fireEvent, waitFor, screen, act } from "@testing-library/react";
import CampaignsPage from "@/app/(authenticated)/owner/marketing/campaigns/page";
import { ActiveBusinessProvider } from "@/context/active-business-context";

const A = { id: "biz-a", name: "Alpha Plumbing" };
const B = { id: "biz-b", name: "Bravo Bakery" };
const po = (id: string, name: string) => ({ id, name, channel: "Email", status: "DRAFT", budget: "10", spend: "0", leads: 0, conversions: 0, revenue: "0" });

type Pending = { url: string; resolve: (r: Response) => void };
let pending: Pending[];
let writes: Array<{ url: string; method: string; body: Record<string, unknown> }>;

const json = (status: number, body: unknown) => ({ ok: status < 400, status, json: async () => body }) as Response;

beforeEach(() => {
  pending = []; writes = []; window.sessionStorage.clear(); window.localStorage.clear();
  vi.stubGlobal("fetch", vi.fn((input: string | URL, init?: RequestInit) => {
    const url = String(input); const method = (init?.method ?? "GET").toUpperCase();
    if (url.includes("/api/owner/businesses")) return Promise.resolve(json(200, { businesses: [A, B] }));
    if (url.includes("/api/owner/marketing/campaigns") && method === "GET") return new Promise<Response>((resolve) => pending.push({ url, resolve }));
    if (method !== "GET") { writes.push({ url, method, body: JSON.parse(String(init?.body ?? "{}")) }); return Promise.resolve(json(200, { id: "x" })); }
    return Promise.resolve(json(404, { error: "nf" }));
  }));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const reqFor = (id: string) => pending.filter((p) => p.url.includes(`businessId=${id}`));
const mount = () => render(<ActiveBusinessProvider><CampaignsPage /></ActiveBusinessProvider>);
const switchTo = async (id: string) => { const sel = await screen.findByTestId("business-context-selector"); fireEvent.change(sel, { target: { value: id } }); };

describe("campaigns business-switch integrity (A-06)", () => {
  it("while B loads, A's items are not on screen at any point; B's items appear on arrival", async () => {
    mount();
    await waitFor(() => expect(reqFor(A.id).length).toBe(1));
    await act(async () => reqFor(A.id)[0].resolve(json(200, { campaigns: [po("a1", "Alpha Launch")] })));
    await screen.findByText("Alpha Launch");
    const seen: string[] = [];
    const obs = new MutationObserver(() => seen.push(document.body.textContent ?? ""));
    obs.observe(document.body, { childList: true, subtree: true, characterData: true });
    await switchTo(B.id);
    await waitFor(() => expect(reqFor(B.id).length).toBe(1));
    expect(screen.queryByText("Alpha Launch")).toBeNull();
    expect(screen.getByText("Loading campaigns…")).toBeTruthy();
    await act(async () => reqFor(B.id)[0].resolve(json(200, { campaigns: [po("b1", "Bravo Launch")] })));
    await screen.findByText("Bravo Launch");
    obs.disconnect();
    expect(seen.filter((t) => t.includes("Alpha Launch") && t.includes("Bravo")).length).toBe(0);
  });

  it("when B fails, an error with a retry is shown and A's items never return; retry recovers", async () => {
    mount();
    await waitFor(() => expect(reqFor(A.id).length).toBe(1));
    await act(async () => reqFor(A.id)[0].resolve(json(200, { campaigns: [po("a1", "Alpha Launch")] })));
    await screen.findByText("Alpha Launch");
    await switchTo(B.id);
    await waitFor(() => expect(reqFor(B.id).length).toBe(1));
    await act(async () => reqFor(B.id)[0].resolve(json(500, { error: "down" })));
    await screen.findByRole("alert");
    expect(screen.queryByText("Alpha Launch")).toBeNull();
    expect(screen.queryByText("No campaigns yet")).toBeNull(); // an error is not an empty business
    fireEvent.click(screen.getByText("Try again"));
    await waitFor(() => expect(reqFor(B.id).length).toBe(2));
    await act(async () => reqFor(B.id)[1].resolve(json(200, { campaigns: [po("b1", "Bravo Launch")] })));
    await screen.findByText("Bravo Launch");
  });

  it("a campaign form opened for A and created after switching to B is written to A, never B, and says so", async () => {
    mount();
    await waitFor(() => expect(reqFor(A.id).length).toBe(1));
    await act(async () => reqFor(A.id)[0].resolve(json(200, { campaigns: [po("a1", "Alpha Launch")] })));
    await screen.findByText("Alpha Launch");
    fireEvent.click(screen.getByText("+ New Campaign", { selector: "button" }));
    await screen.findByLabelText("Campaign name");
    fireEvent.change(screen.getByLabelText("Campaign name"), { target: { value: "Draft Campaign" } });
    await switchTo(B.id);
    await screen.findByText(/not the business now selected/);
    expect(screen.getByRole("status").textContent).toContain(A.name);
    fireEvent.click(screen.getByText("Create campaign"));
    await waitFor(() => expect(writes.length).toBe(1));
    expect(writes[0].body.businessId).toBe(A.id);
    expect(writes[0].body.name).toBe("Draft Campaign");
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

  it("an EDIT opened for A and saved after switching to B patches A's campaign with A's business id (never B)", async () => {
    mount();
    await waitFor(() => expect(reqFor(A.id).length).toBe(1));
    await act(async () => reqFor(A.id)[0].resolve(json(200, { campaigns: [po("a1", "Alpha Launch")] })));
    await screen.findByText("Alpha Launch");
    fireEvent.click(screen.getByText("Edit"));
    await screen.findByLabelText("Campaign name");
    await switchTo(B.id);
    await screen.findByText(/not the business now selected/);
    fireEvent.click(screen.getByText("Save changes"));
    await waitFor(() => expect(writes.length).toBe(1));
    expect(writes[0].method).toBe("PATCH");
    expect(writes[0].url).toContain("/campaigns/a1");
    expect(writes[0].body.businessId).toBe(A.id);
  });
});
