/** A-06: "My work" on /owner/tasks lists only the selected business's items (plus workspace-level ones) at every render, including right after a switch and when the reload fails. */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, cleanup, screen, fireEvent, waitFor } from "@testing-library/react";
import OwnerTasksPage from "@/app/(authenticated)/owner/tasks/page";
import { ActiveBusinessProvider, useActiveBusiness } from "@/context/active-business-context";
import { BIZ_A, BIZ_B, jsonResponse, seedActiveBusiness } from "../owner-error-banner-a11y-fixtures";

const item = (id: string, businessId: string | null, summary: string) => ({ id, taskKey: `k-${id}`, businessId, ownerVisibleSummary: summary, status: "IN_PROGRESS", severity: "MEDIUM", executionRoute: "CREATE_CORRECTION_TASK", workStartedAt: null });
function Switch({ to }: { to: string }) { const { setActiveBusinessId } = useActiveBusiness(); return <button onClick={() => setActiveBusinessId(to)}>switch</button>; }

beforeEach(() => { window.sessionStorage.clear(); window.localStorage.clear(); seedActiveBusiness(BIZ_A.id); });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe("tasks page: My work is business-scoped at render time", () => {
  it("after a switch to B, A's items vanish at once, workspace-level items stay, and a failing reload never brings A's back", async () => {
    let workCalls = 0; let failing = false;
    vi.stubGlobal("fetch", vi.fn(async (input: string | URL) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url === "/api/owner/businesses") return jsonResponse({ businesses: [BIZ_A, BIZ_B] });
      if (url.includes("/api/owner/process-execution")) {
        workCalls += 1;
        if (failing) return jsonResponse({ error: "unavailable" }, false, 503);
        return jsonResponse({ tasks: [item("1", BIZ_A.id, "Alpha repaint"), item("2", BIZ_B.id, "Bravo recipe"), item("3", null, "Shared audit")] });
      }
      if (url.includes("/api/owner/tasks")) return jsonResponse({ tasks: [], count: 0 });
      return jsonResponse({});
    }));
    render(<ActiveBusinessProvider><Switch to={BIZ_B.id} /><OwnerTasksPage /></ActiveBusinessProvider>);
    await screen.findByText("Alpha repaint");
    expect(screen.queryByText("Bravo recipe")).toBeNull();
    expect(screen.getByText("Shared audit")).toBeTruthy();
    const before = workCalls; failing = true;
    fireEvent.click(screen.getByText("switch"));
    expect(screen.queryByText("Alpha repaint")).toBeNull();
    await waitFor(() => expect(workCalls).toBeGreaterThan(before));
    expect(screen.queryByText("Alpha repaint")).toBeNull();
    expect(screen.getByText("Shared audit")).toBeTruthy();
  });
});
