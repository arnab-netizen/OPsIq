import { describe, it, expect, vi, afterEach } from "vitest";
import { render, cleanup, screen, fireEvent, waitFor } from "@testing-library/react";
import { ScimTokens } from "@/components/team/ScimTokens";

const res = (data: unknown, status = 200) => ({ ok: status < 400, status, json: async () => data }) as unknown as Response;
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe("ScimTokens", () => {
  it("creates a token (shown once), lists tokens, revokes through the server and surfaces refusals", async () => {
    let tokens = [{ id: "t1", name: "Okta", createdAt: "2026-12-01T00:00:00Z", lastUsedAt: null }];
    const calls: string[] = [];
    vi.stubGlobal("fetch", vi.fn(async (u: string, i?: RequestInit) => {
      calls.push(`${i?.method ?? "GET"} ${u}`);
      if (i?.method === "POST") return tokens.length > 1 ? res({ error: "Too many active SCIM tokens. Revoke one first." }, 409) : (tokens = [...tokens, { id: "t2", name: "Entra", createdAt: "2026-12-02T00:00:00Z", lastUsedAt: null }], res({ id: "t2", name: "Entra", token: "scim_" + "a".repeat(48) }, 201));
      if (i?.method === "DELETE") { tokens = tokens.filter((t) => !u.endsWith(t.id)); return res({ revoked: true }); }
      return res({ tokens });
    }));
    render(<ScimTokens />);
    await screen.findAllByTestId("scim-token-item");
    expect(screen.getByRole("button", { name: "Create token" })).toHaveProperty("disabled", true);
    fireEvent.change(screen.getByLabelText("Token name"), { target: { value: "Entra" } });
    fireEvent.click(screen.getByRole("button", { name: "Create token" }));
    await waitFor(() => expect(screen.getByTestId("scim-fresh").textContent).toContain("scim_" + "a".repeat(48)));
    await waitFor(() => expect(screen.getAllByTestId("scim-token-item")).toHaveLength(2));
    fireEvent.change(screen.getByLabelText("Token name"), { target: { value: "Third" } });
    fireEvent.click(screen.getByRole("button", { name: "Create token" }));
    await waitFor(() => expect(screen.getByTestId("scim-error").textContent).toMatch(/Too many active/));
    fireEvent.click(screen.getAllByRole("button", { name: "Revoke" })[0]);
    await waitFor(() => expect(screen.getAllByTestId("scim-token-item")).toHaveLength(1));
    expect(calls).toContain("DELETE /api/owner/scim-tokens/t1");
  });
});
