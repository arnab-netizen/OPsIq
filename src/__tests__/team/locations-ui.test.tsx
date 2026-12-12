import { describe, it, expect, vi, afterEach } from "vitest";
import { render, cleanup, screen, fireEvent, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { CapabilitiesProvider } from "@/context/capabilities-context";
import { CAPABILITIES } from "@/domain/constants/capabilities";
import { LocationsManager } from "@/components/team/LocationsManager";

const as = (caps: readonly string[], ui: ReactNode) => <CapabilitiesProvider capabilities={caps}>{ui}</CapabilitiesProvider>;
const res = (data: unknown, status = 200) => ({ ok: status < 400, status, json: async () => data }) as unknown as Response;
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe("LocationsManager", () => {
  it("viewers see locations but no create/archive controls", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => res({ locations: [{ id: "a", name: "North" }] })));
    render(as([CAPABILITIES.OWNER_VIEW], <LocationsManager />));
    await screen.findByTestId("location-item");
    expect(screen.queryByRole("button", { name: "Archive" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Add location" })).toBeNull();
  });
  it("managers create and archive through the server and see its refusals", async () => {
    const calls: string[] = [];
    vi.stubGlobal("fetch", vi.fn(async (u: string, i?: RequestInit) => {
      calls.push(`${i?.method ?? "GET"} ${u}`);
      if (i?.method === "POST") return res({ error: "A location with that name already exists." }, 409);
      return res({ locations: [{ id: "a", name: "North" }] });
    }));
    render(as([CAPABILITIES.OWNER_VIEW, CAPABILITIES.OWNER_MANAGE], <LocationsManager />));
    await screen.findByTestId("location-item");
    fireEvent.change(screen.getByLabelText(/New location name/), { target: { value: "North" } });
    fireEvent.click(screen.getByRole("button", { name: "Add location" }));
    await waitFor(() => expect(screen.getByTestId("location-error").textContent).toMatch(/already exists/));
    fireEvent.click(screen.getByRole("button", { name: "Archive" }));
    await waitFor(() => expect(calls).toContain("DELETE /api/owner/locations/a"));
  });
});
