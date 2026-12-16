import { describe, it, expect, afterEach, vi } from "vitest";
import { render, screen, cleanup, fireEvent, waitFor } from "@testing-library/react";
import { StandingInstructionsPanel } from "@/components/owner/StandingInstructionsPanel";

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });
const row = { id: "i1", scope: "finance.routine", allowedActionTypes: ["send_payment_reminder"], forbiddenActionTypes: ["pay_vendor"], maxAmount: 5000, riskClass: "low", status: "active", validUntil: null };

describe("StandingInstructionsPanel", () => {
  it("lists what OpsIQ may do without asking, and posts a new instruction scoped to the active business", async () => {
    const posts: Array<Record<string, unknown>> = [];
    vi.stubGlobal("fetch", vi.fn(async (_u: string, init?: RequestInit) => {
      if (init?.method === "POST") { posts.push(JSON.parse(init.body as string)); return new Response("{}", { status: 201 }); }
      return new Response(JSON.stringify({ instructions: [row] }), { status: 200 });
    }));
    render(<StandingInstructionsPanel businessId="b1" />);
    expect(await screen.findByText("finance.routine")).toBeTruthy();
    expect(screen.getByText(/Allowed: send_payment_reminder/)).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Scope"), { target: { value: "ops.routine" } });
    fireEvent.change(screen.getByLabelText("Allowed actions"), { target: { value: "reorder_stock, notify_supplier" } });
    fireEvent.change(screen.getByLabelText("Maximum amount"), { target: { value: "2000" } });
    fireEvent.click(screen.getByText("Save standing instruction"));
    await waitFor(() => expect(posts).toHaveLength(1));
    expect(posts[0]).toMatchObject({ businessId: "b1", scope: "ops.routine", allowedActionTypes: ["reorder_stock", "notify_supplier"], maxAmount: 2000, riskClass: "low" });
  });
  it("says every approval comes to the owner when none exist, and shows a refusal honestly", async () => {
    vi.stubGlobal("fetch", vi.fn(async (_u: string, init?: RequestInit) => (init?.method === "POST" ? new Response("{}", { status: 403 }) : new Response(JSON.stringify({ instructions: [] }), { status: 200 }))));
    render(<StandingInstructionsPanel />);
    expect(await screen.findByText(/every approval comes to you/)).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Scope"), { target: { value: "x" } });
    fireEvent.click(screen.getByText("Save standing instruction"));
    expect(await screen.findByRole("alert")).toBeTruthy();
  });
  it("offers revoke only for an effectively active instruction and posts to its revoke route", async () => {
    const calls: string[] = [];
    const rows = [{ ...row, effectiveStatus: "active" }, { ...row, id: "i2", scope: "old.scope", effectiveStatus: "expired", validUntil: "2026-01-01T00:00:00.000Z" }];
    vi.stubGlobal("fetch", vi.fn(async (u: string, init?: RequestInit) => {
      if (init?.method === "POST") { calls.push(u); return new Response("{}", { status: 200 }); }
      return new Response(JSON.stringify({ instructions: rows }), { status: 200 });
    }));
    render(<StandingInstructionsPanel />);
    expect(await screen.findByText("old.scope")).toBeTruthy();
    expect(screen.queryByText("Revoke old.scope")).toBeNull(); // expired: nothing to revoke
    fireEvent.click(screen.getByText("Revoke finance.routine"));
    await waitFor(() => expect(calls).toEqual(["/api/owner/standing-instructions/i1/revoke"]));
  });

  it("offers a download of what OpsIQ remembers (read-only export, underlined at rest)", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ rows: [] }), { status: 200 })));
    render(<StandingInstructionsPanel />);
    const link = await screen.findByRole("link", { name: /download what opsiq remembers/i });
    expect(link).toHaveAttribute("href", "/api/owner/memory-export");
    expect(link.className.split(/\s+/)).toContain("underline");
  });
});
