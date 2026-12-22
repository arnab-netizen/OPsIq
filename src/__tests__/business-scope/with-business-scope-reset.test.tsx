import { describe, it, expect, afterEach } from "vitest";
import { render, cleanup, screen, act, fireEvent } from "@testing-library/react";
import { useEffect, useState } from "react";
import { withBusinessScopeReset } from "@/lib/business-scope/with-business-scope-reset";
import { ActiveBusinessProvider, useActiveBusiness } from "@/context/active-business-context";
import { vi } from "vitest";

afterEach(() => { cleanup(); vi.unstubAllGlobals(); window.sessionStorage.clear(); window.localStorage.clear(); });

function Body() {
  const { activeBusinessId, setActiveBusinessId } = useActiveBusiness();
  const [rows, setRows] = useState<string[]>([]);
  const [draft, setDraft] = useState("");
  const renders = (globalThis as { __renders?: Array<{ sel: string | null; rows: string[]; draft: string }> });
  (renders.__renders ??= []).push({ sel: activeBusinessId, rows, draft });
  useEffect(() => { if (activeBusinessId) void Promise.resolve().then(() => setRows([`rows-of-${activeBusinessId}`])); }, [activeBusinessId]);
  return (
    <div>
      <span data-testid="rows">{rows.join(",") || "none"}</span>
      <input data-testid="draft" value={draft} onChange={(e) => setDraft(e.target.value)} />
      <button onClick={() => setActiveBusinessId("B")}>to-B</button>
      <button onClick={() => setActiveBusinessId("A")}>to-A</button>
    </div>
  );
}
const Page = withBusinessScopeReset(Body);

describe("withBusinessScopeReset", () => {
  it("every render for a new business starts from initial state: no previous rows or draft at any render", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ businesses: [{ id: "A", name: "Alpha" }, { id: "B", name: "Bravo" }] }) })));
    (globalThis as { __renders?: unknown[] }).__renders = [];
    window.sessionStorage.setItem("opsiq.activeBusinessId", "A");
    render(<ActiveBusinessProvider><Page /></ActiveBusinessProvider>);
    await act(async () => { await Promise.resolve(); });
    await screen.findByText("rows-of-A");
    fireEvent.change(screen.getByTestId("draft"), { target: { value: "draft for A" } });
    fireEvent.click(screen.getByText("to-B"));
    await screen.findByText("rows-of-B");
    const log = (globalThis as { __renders: Array<{ sel: string | null; rows: string[]; draft: string }> }).__renders;
    const bad = log.filter((r) => r.sel === "B" && (r.rows.some((x) => x.includes("of-A")) || r.draft !== ""));
    expect(bad).toEqual([]);
    expect((screen.getByTestId("draft") as HTMLInputElement).value).toBe("");
  });
});
