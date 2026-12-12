import { describe, it, expect, vi, afterEach } from "vitest";
import { render, cleanup, screen, fireEvent, waitFor } from "@testing-library/react";
import { ReassignTask } from "@/components/team/ReassignTask";

const res = (data: unknown, status = 200) => ({ ok: status < 400, status, json: async () => data }) as unknown as Response;
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe("ReassignTask", () => {
  it("needs a person and a reason, posts to the server, surfaces refusals, and refreshes on success", async () => {
    const calls: string[] = [];
    let attempt = 0;
    vi.stubGlobal("fetch", vi.fn(async (u: string, i?: RequestInit) => {
      if (i?.method === "POST") { calls.push(`${u} ${i.body}`); return ++attempt === 1 ? res({ error: "That person is outside your reporting line." }, 400) : res({ taskId: "t1", assignedUserId: "b" }); }
      return res({ members: [{ userId: "a", name: "Ada", email: null }, { userId: "b", name: "Ben", email: null }] });
    }));
    const done = vi.fn();
    render(<ReassignTask taskId="t1" currentUserId="a" onDone={done} />);
    await screen.findByRole("option", { name: "Ben" });
    expect(screen.queryByRole("option", { name: "Ada" })).toBeNull(); // not the current assignee
    expect(screen.getByRole("button", { name: "Reassign" })).toHaveProperty("disabled", true);
    fireEvent.change(screen.getByLabelText("Reassign to"), { target: { value: "b" } });
    fireEvent.change(screen.getByLabelText("Reason"), { target: { value: "Ada is away" } });
    fireEvent.click(screen.getByRole("button", { name: "Reassign" }));
    await waitFor(() => expect(screen.getByTestId("reassign-error").textContent).toMatch(/reporting line/));
    expect(done).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Reassign" }));
    await waitFor(() => expect(done).toHaveBeenCalledTimes(1));
    expect(calls[1]).toBe('/api/owner/tasks/t1/reassign {"newAssigneeId":"b","reason":"Ada is away"}');
  });
});
