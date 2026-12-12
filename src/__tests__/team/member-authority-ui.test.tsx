import { describe, it, expect, vi, afterEach } from "vitest";
import { render, cleanup, screen, fireEvent, waitFor } from "@testing-library/react";
import { MemberAuthority } from "@/components/team/MemberAuthority";

const res = (data: unknown, status = 200) => ({ ok: status < 400, status, json: async () => data }) as unknown as Response;
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe("MemberAuthority", () => {
  it("saves limits through the server, converts the amount to cents, and shows its refusals; admins have no form", async () => {
    const puts: Array<{ u: string; b: unknown }> = [];
    vi.stubGlobal("fetch", vi.fn(async (u: string, i?: RequestInit) => {
      if (i?.method === "PUT") { puts.push({ u, b: JSON.parse(String(i.body)) }); return puts.length === 1 ? res({ error: "That person is not an active member of this workspace." }, 400) : res({}); }
      return res({ members: [
        { userId: "u1", role: "submitter", name: "Sam", email: "s@x.test", allowedTaskTypes: ["inventory"], maxAmountCents: null },
        { userId: "u2", role: "admin", name: "Ann", email: "a@x.test", allowedTaskTypes: [], maxAmountCents: null },
      ] });
    }));
    render(<MemberAuthority />);
    await screen.findAllByTestId("member-authority-item");
    expect(screen.getAllByRole("button", { name: "Save" })).toHaveLength(1);
    fireEvent.change(screen.getByLabelText(/Largest amount/), { target: { value: "12.50" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(screen.getByTestId("authority-error").textContent).toMatch(/not an active member/));
    expect(puts[0]).toEqual({ u: "/api/owner/members/u1/authority", b: { allowedTaskTypes: ["inventory"], maxAmountCents: 1250 } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(puts).toHaveLength(2));
  });
});
