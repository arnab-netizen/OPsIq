/**
 * A-08 (comprehension part): the Learning page printed "Business <raw uuid>" for each candidate. An owner
 * cannot act on an internal id. It must show the business's NAME, and a plain fallback (never the id) when the
 * business is not in the owner's active list. This test does not change which candidates are listed.
 */
import { describe, it, expect, vi, afterEach, beforeEach } from "vitest";
import { render, cleanup, screen, waitFor } from "@testing-library/react";
import OwnerLearningPage from "@/app/(authenticated)/owner/learning/page";
import { ActiveBusinessProvider } from "@/context/active-business-context";

const BIZ_A = { id: "11111111-1111-4111-8111-111111111111", name: "Acme Bakery", currency: "USD" };
const UNKNOWN_ID = "99999999-9999-4999-8999-999999999999";
const json = (data: unknown) => ({ ok: true, status: 200, json: async () => data }) as Response;

function candidate(id: string, businessId: string) {
  return {
    id, businessId, eligibilityStatus: "LEARNING_ELIGIBLE_VERIFIED_OUTCOME", evidenceSourceType: "owner_manual_entry",
    evidenceSummary: `summary ${id}`, promotionLocked: false, humanReviewed: false, createdAt: new Date().toISOString(),
  };
}

beforeEach(() => {
  window.sessionStorage.clear();
  window.localStorage.clear();
  vi.stubGlobal("fetch", vi.fn(async (input: string | URL) => {
    const url = typeof input === "string" ? input : input.toString();
    if (url.includes("/api/owner/businesses")) return json({ businesses: [BIZ_A] });
    if (url.includes("/api/owner/learning-candidates")) return json([candidate("c1", BIZ_A.id), candidate("c2", UNKNOWN_ID)]);
    return json({});
  }));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe("Learning page — candidate business label", () => {
  it("shows the business name, never the raw id, and a plain fallback for a business outside the active list", async () => {
    render(<ActiveBusinessProvider><OwnerLearningPage /></ActiveBusinessProvider>);
    await waitFor(() => expect(screen.getByText("summary c1")).toBeInTheDocument());
    await waitFor(() => expect(screen.getByText(/Acme Bakery/)).toBeInTheDocument());
    expect(screen.getByText(/Another business/i)).toBeInTheDocument();
    expect(document.body.textContent).not.toContain(BIZ_A.id);
    expect(document.body.textContent).not.toContain(UNKNOWN_ID);
  });
});
