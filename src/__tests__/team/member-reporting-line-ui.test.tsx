import { describe, it, expect, vi, afterEach } from "vitest";
import { render, cleanup, screen, fireEvent, waitFor } from "@testing-library/react";
import { MemberAuthority } from "@/components/team/MemberAuthority";

const res = (data: unknown, status = 200) => ({ ok: status < 400, status, json: async () => data }) as unknown as Response;
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe("MemberAuthority reporting line", () => {
  it("changes a reporting line through the server and surfaces a refusal (loop)", async () => {
    let members = [
      { userId: "a", role: "admin", managerId: null, name: "Ada", email: null, allowedTaskTypes: [], maxAmountCents: null },
      { userId: "b", role: "submitter", managerId: null, name: "Ben", email: null, allowedTaskTypes: [], maxAmountCents: null },
    ];
    const calls: string[] = [];
    vi.stubGlobal("fetch", vi.fn(async (u: string, i?: RequestInit) => {
      if (i?.method === "PUT" && u.endsWith("/manager")) {
        calls.push(`${u} ${i.body}`);
        const b = JSON.parse(i.body as string);
        if (u.includes("/a/") && b.managerId === "b") return res({ error: "That would create a reporting loop." }, 400);
        members = members.map((m) => (u.includes(`/${m.userId}/`) ? { ...m, managerId: b.managerId } : m));
        return res({});
      }
      return res({ members });
    }));
    render(<MemberAuthority />);
    const selects = await screen.findAllByLabelText("Reports to");
    fireEvent.change(selects[1], { target: { value: "a" } }); // Ben reports to Ada
    await waitFor(() => expect(calls).toContain('/api/owner/members/b/manager {"managerId":"a"}'));
    await waitFor(() => expect((screen.getAllByLabelText("Reports to")[1] as HTMLSelectElement).value).toBe("a"));
    fireEvent.change(screen.getAllByLabelText("Reports to")[0], { target: { value: "b" } }); // Ada under Ben: loop
    await waitFor(() => expect(screen.getByTestId("authority-error").textContent).toMatch(/loop/));
  });
});
