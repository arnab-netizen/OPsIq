import { describe, it, expect, vi, afterEach } from "vitest";
import { render, cleanup, screen, fireEvent, waitFor } from "@testing-library/react";
import { SsoSettings } from "@/components/team/SsoSettings";

const res = (data: unknown, status = 200) => ({ ok: status < 400, status, json: async () => data }) as unknown as Response;
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe("SsoSettings", () => {
  it("saves through the server (secret sent, then cleared and never read back) and surfaces refusals", async () => {
    const calls: Array<{ m: string; u: string; b?: string }> = [];
    let cfg: unknown = null;
    vi.stubGlobal("fetch", vi.fn(async (u: string, i?: RequestInit) => {
      calls.push({ m: i?.method ?? "GET", u, b: i?.body as string | undefined });
      if (i?.method === "PUT") {
        const b = JSON.parse(i.body as string);
        if (b.issuer.startsWith("http:")) return res({ error: "Issuer must use https." }, 400);
        cfg = { issuer: b.issuer, clientId: b.clientId, enabled: b.enabled }; return res({ sso: cfg });
      }
      return res({ sso: cfg });
    }));
    render(<SsoSettings />);
    await screen.findByLabelText("Issuer URL");
    const save = screen.getByRole("button", { name: "Save" });
    expect(save).toHaveProperty("disabled", true);
    fireEvent.change(screen.getByLabelText("Issuer URL"), { target: { value: "http://idp.example.com" } });
    fireEvent.change(screen.getByLabelText("Client ID"), { target: { value: "cid" } });
    fireEvent.change(screen.getByLabelText("Client secret"), { target: { value: "s3cret-value" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(screen.getByTestId("sso-error").textContent).toMatch(/https/));
    fireEvent.change(screen.getByLabelText("Issuer URL"), { target: { value: "https://idp.example.com" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(screen.getByTestId("sso-saved")).toBeTruthy());
    expect((screen.getByLabelText("Client secret") as HTMLInputElement).value).toBe("");
    expect(calls.filter((c) => c.m === "PUT")).toHaveLength(2);
    expect(await screen.findByRole("button", { name: "Link my sign-in" })).toHaveProperty("disabled", true); // not enabled yet
  });
});
