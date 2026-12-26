import { describe, it, expect, afterEach } from "vitest";
import { render, cleanup, screen, act, waitFor } from "@testing-library/react";
import { StrictMode } from "react";
import { BIZ, makeController, Scoped, LegacyUngated, mismatches, type RenderRecord } from "./scope-harness";
import { businessScopeKey } from "@/lib/business-scope/use-business-scoped-data";

afterEach(cleanup);
const text = (id: string) => screen.getByTestId(id).textContent;
const settle = () => act(async () => { await Promise.resolve(); });

describe("A-06 reproduction: the original ungated pattern shows the previous business's data", () => {
  it("ORIGINAL implementation renders A's figures while B is selected (fails the invariant)", async () => {
    const c = makeController(); const log: RenderRecord[] = [];
    const { rerender } = render(<LegacyUngated businessId="A" loader={c.loader} log={log} />);
    await act(async () => c.last("A").resolve(BIZ.A));
    rerender(<LegacyUngated businessId="B" loader={c.loader} log={log} />);
    await settle();
    expect(text("data")).toContain("A|USD|1111"); // previous business under B's selection, B still pending
    expect(mismatches(log).length).toBeGreaterThan(0);
  });
  it("ORIGINAL implementation keeps A's data forever when B's request fails", async () => {
    const c = makeController(); const log: RenderRecord[] = [];
    const { rerender } = render(<LegacyUngated businessId="A" loader={c.loader} log={log} />);
    await act(async () => c.last("A").resolve(BIZ.A));
    rerender(<LegacyUngated businessId="B" loader={c.loader} log={log} />);
    await act(async () => c.last("B").reject(new Error("network")));
    expect(text("data")).toContain("A|USD|1111");
  });
});

describe("shared mechanism: the invariant holds at every render", () => {
  it("1. A->B with B delayed: B never shows A's data, status is loading", async () => {
    const c = makeController(); const log: RenderRecord[] = [];
    const { rerender } = render(<Scoped businessId="A" loader={c.loader} log={log} />);
    await act(async () => c.last("A").resolve(BIZ.A));
    expect(text("data")).toContain("A|USD|1111");
    rerender(<Scoped businessId="B" loader={c.loader} log={log} />);
    expect(text("status")).toBe("loading");
    expect(text("data")).toBe("none");
    await act(async () => c.last("B").resolve(BIZ.B));
    expect(text("data")).toContain("B|GBP|2222");
    expect(mismatches(log)).toEqual([]);
  });

  it("2. A->B with B failing: error state, A's data never reappears", async () => {
    const c = makeController(); const log: RenderRecord[] = [];
    const { rerender } = render(<Scoped businessId="A" loader={c.loader} log={log} />);
    await act(async () => c.last("A").resolve(BIZ.A));
    rerender(<Scoped businessId="B" loader={c.loader} log={log} />);
    await act(async () => c.last("B").reject(new Error("boom")));
    expect(text("status")).toBe("error");
    expect(text("data")).toBe("none");
    expect(mismatches(log)).toEqual([]);
  });

  it("3. A->B with A's response arriving late: ignored", async () => {
    const c = makeController(); const log: RenderRecord[] = [];
    const { rerender } = render(<Scoped businessId="A" loader={c.loader} log={log} />);
    rerender(<Scoped businessId="B" loader={c.loader} log={log} />);
    await act(async () => c.last("B").resolve(BIZ.B));
    await act(async () => c.forBusiness("A")[0].resolve(BIZ.A));
    expect(text("data")).toContain("B|GBP|2222");
    expect(mismatches(log)).toEqual([]);
  });

  it("4. A->B->A rapid: the first A response (older generation) is rejected, only the newest A request commits", async () => {
    const c = makeController(); const log: RenderRecord[] = [];
    const { rerender } = render(<Scoped businessId="A" loader={c.loader} log={log} />);
    rerender(<Scoped businessId="B" loader={c.loader} log={log} />);
    rerender(<Scoped businessId="A" loader={c.loader} log={log} />);
    const [a1, a2] = c.forBusiness("A");
    expect(a1.signal.aborted).toBe(true);
    await act(async () => a1.resolve({ ...BIZ.A, amount: 9999 })); // obsolete A, same business, older generation
    expect(text("status")).toBe("loading");
    await act(async () => a2.resolve(BIZ.A));
    expect(text("data")).toContain("A|USD|1111");
    await act(async () => c.last("B").resolve(BIZ.B));
    expect(text("data")).toContain("A|USD|1111");
    expect(mismatches(log)).toEqual([]);
  });

  it("5. ten successive switches with deliberately reordered responses end on the last selection", async () => {
    const c = makeController(); const log: RenderRecord[] = [];
    const seq = ["A", "B", "C", "A", "B", "C", "A", "B", "C", "B"];
    const { rerender } = render(<Scoped businessId={seq[0]} loader={c.loader} log={log} />);
    for (const id of seq.slice(1)) rerender(<Scoped businessId={id} loader={c.loader} log={log} />);
    expect(c.calls.length).toBe(10);
    for (const call of [...c.calls].reverse()) await act(async () => call.resolve(BIZ[call.scope.businessId!])); // newest first, oldest last
    expect(text("data")).toContain("B|GBP|2222");
    expect(mismatches(log)).toEqual([]);
  });

  it("6. current success followed by obsolete success: obsolete ignored", async () => {
    const c = makeController(); const log: RenderRecord[] = [];
    const { rerender } = render(<Scoped businessId="A" loader={c.loader} log={log} />);
    rerender(<Scoped businessId="B" loader={c.loader} log={log} />);
    await act(async () => c.last("B").resolve(BIZ.B));
    await act(async () => c.forBusiness("A")[0].resolve(BIZ.A));
    expect(text("data")).toContain("B|GBP|2222");
    expect(text("status")).toBe("ready");
  });

  it("7. current success followed by obsolete failure: current state is not replaced by the error", async () => {
    const c = makeController(); const log: RenderRecord[] = [];
    const { rerender } = render(<Scoped businessId="A" loader={c.loader} log={log} />);
    rerender(<Scoped businessId="B" loader={c.loader} log={log} />);
    await act(async () => c.last("B").resolve(BIZ.B));
    await act(async () => c.forBusiness("A")[0].reject(new Error("late failure for A")));
    expect(text("status")).toBe("ready");
    expect(text("data")).toContain("B|GBP|2222");
  });

  it("9. distinct currencies and values are never cross-labelled", async () => {
    const c = makeController(); const log: RenderRecord[] = [];
    const { rerender } = render(<Scoped businessId="A" loader={c.loader} log={log} />);
    await act(async () => c.last("A").resolve(BIZ.A));
    rerender(<Scoped businessId="B" loader={c.loader} log={log} />);
    await act(async () => c.last("B").resolve(BIZ.B));
    for (const r of log) if (r.shown) expect(r.shown.currency).toBe(BIZ[r.selected!].currency);
  });

  it("17. unmount then remount starts clean and ignores a response issued before unmount", async () => {
    const c = makeController(); const log: RenderRecord[] = [];
    const first = render(<Scoped businessId="A" loader={c.loader} log={log} />);
    const stale = c.last("A");
    first.unmount();
    expect(stale.signal.aborted).toBe(true);
    render(<Scoped businessId="B" loader={c.loader} log={log} />);
    await act(async () => stale.resolve(BIZ.A));
    expect(text("status")).toBe("loading");
    await act(async () => c.last("B").resolve(BIZ.B));
    expect(text("data")).toContain("B|GBP|2222");
    expect(mismatches(log)).toEqual([]);
  });

  it("React Strict Mode (double effect) still commits exactly the latest generation", async () => {
    const c = makeController(); const log: RenderRecord[] = [];
    render(<StrictMode><Scoped businessId="A" loader={c.loader} log={log} /></StrictMode>);
    const calls = c.forBusiness("A");
    expect(calls.length).toBeGreaterThanOrEqual(2);
    await act(async () => calls[0].resolve({ ...BIZ.A, amount: 1 }));
    expect(text("status")).toBe("loading");
    await act(async () => calls[calls.length - 1].resolve(BIZ.A));
    expect(text("data")).toContain("A|USD|1111");
  });

  it("refresh keeps the current business's own result visible and only that", async () => {
    const c = makeController(); const log: RenderRecord[] = [];
    render(<Scoped businessId="A" loader={c.loader} log={log} />);
    await act(async () => c.last("A").resolve(BIZ.A));
    await act(async () => { screen.getByText("retry").click(); });
    expect(text("data")).toContain("A|USD|1111");
    expect(c.forBusiness("A").length).toBe(2);
  });

  it("retry after an error requests again and recovers", async () => {
    const c = makeController(); const log: RenderRecord[] = [];
    render(<Scoped businessId="B" loader={c.loader} log={log} />);
    await act(async () => c.last("B").reject(new Error("x")));
    expect(text("status")).toBe("error");
    await act(async () => { screen.getByText("retry").click(); });
    await act(async () => c.last("B").resolve(BIZ.B));
    await waitFor(() => expect(text("status")).toBe("ready"));
  });

  it("no selection or disabled context keeps the hook idle and issues no request", () => {
    const c = makeController(); const log: RenderRecord[] = [];
    render(<Scoped businessId={null} loader={c.loader} log={log} />);
    expect(c.calls.length).toBe(0);
    expect(text("status")).toBe("idle");
    cleanup();
    render(<Scoped businessId="A" loader={c.loader} log={log} enabled={false} />);
    expect(c.calls.length).toBe(0);
  });
});

describe("scope identity", () => {
  it("includes account/workspace, business, location and query; different values never collide", () => {
    const k = (s: Parameters<typeof businessScopeKey>[0]) => businessScopeKey(s);
    expect(k({ businessId: null })).toBeNull();
    const base = k({ businessId: "b", workspaceKey: "w" });
    expect(k({ businessId: "b", workspaceKey: "w2" })).not.toBe(base);
    expect(k({ businessId: "b", workspaceKey: "w", locationId: "l" })).not.toBe(base);
    expect(k({ businessId: "b", workspaceKey: "w", query: "2026-Q1" })).not.toBe(base);
    expect(k({ businessId: "a,b", workspaceKey: "w" })).not.toBe(k({ businessId: "a", workspaceKey: "b,w" }));
  });
});
