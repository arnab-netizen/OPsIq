/** A-06 hostile audit additions: last-good retention is per scope only; account/workspace and query transitions invalidate like a business switch. */
import { describe, it, expect, afterEach } from "vitest";
import { render, cleanup, screen, act, fireEvent } from "@testing-library/react";
import { BIZ, makeController } from "./scope-harness";
import { useBusinessScopedData, type BusinessScope } from "@/lib/business-scope/use-business-scoped-data";
import type { Payload } from "./scope-harness";

afterEach(cleanup);
const text = (id: string) => screen.getByTestId(id).textContent;

function Probe({ scope, loader }: { scope: BusinessScope; loader: (s: AbortSignal, sc: BusinessScope) => Promise<Payload> }) {
  const r = useBusinessScopedData<Payload>(scope, loader);
  const show = (p: Payload | null) => (p ? `${p.businessId}|${p.currency}|${p.amount}` : "none");
  return (<div><span data-testid="status">{r.status}</span><span data-testid="data">{show(r.data)}</span><span data-testid="good">{show(r.lastGood)}</span><button onClick={r.reload}>retry</button></div>);
}

describe("lastGood", () => {
  it("a failed refresh of the SAME business keeps that business's own last good result (data is null, the error is visible)", async () => {
    const c = makeController();
    render(<Probe scope={{ businessId: "A" }} loader={c.loader} />);
    await act(async () => c.last("A").resolve(BIZ.A));
    fireEvent.click(screen.getByText("retry"));
    await act(async () => c.forBusiness("A")[1].reject(new Error("offline")));
    expect(text("status")).toBe("error");
    expect(text("data")).toBe("none");
    expect(text("good")).toBe("A|USD|1111");
  });
  it("never crosses scopes: after A succeeded, B loading and B failing expose no A figures anywhere", async () => {
    const c = makeController();
    const { rerender } = render(<Probe scope={{ businessId: "A" }} loader={c.loader} />);
    await act(async () => c.last("A").resolve(BIZ.A));
    rerender(<Probe scope={{ businessId: "B" }} loader={c.loader} />);
    expect(text("data")).toBe("none"); expect(text("good")).toBe("none");
    await act(async () => c.last("B").reject(new Error("boom")));
    expect(text("status")).toBe("error"); expect(text("data")).toBe("none"); expect(text("good")).toBe("none");
  });
  it("A -> B -> A does not resurrect A's earlier result before the new A response (no cache across scopes)", async () => {
    const c = makeController();
    const { rerender } = render(<Probe scope={{ businessId: "A" }} loader={c.loader} />);
    await act(async () => c.last("A").resolve(BIZ.A));
    rerender(<Probe scope={{ businessId: "B" }} loader={c.loader} />);
    await act(async () => c.last("B").resolve(BIZ.B));
    rerender(<Probe scope={{ businessId: "A" }} loader={c.loader} />);
    expect(text("status")).toBe("loading"); expect(text("data")).toBe("none"); expect(text("good")).toBe("none");
  });
});

describe("account / workspace / query transitions", () => {
  it("the same business id under a different signed-in account or workspace is a different scope: nothing carries over", async () => {
    const c = makeController();
    const { rerender } = render(<Probe scope={{ businessId: "A", workspaceKey: "user1:ws1" }} loader={c.loader} />);
    await act(async () => c.last("A").resolve(BIZ.A));
    rerender(<Probe scope={{ businessId: "A", workspaceKey: "user2:ws2" }} loader={c.loader} />);
    expect(text("status")).toBe("loading"); expect(text("data")).toBe("none"); expect(text("good")).toBe("none");
  });
  it("a query (period/filter) change is a different scope", async () => {
    const c = makeController();
    const { rerender } = render(<Probe scope={{ businessId: "A", query: "2026-Q1" }} loader={c.loader} />);
    await act(async () => c.last("A").resolve(BIZ.A));
    rerender(<Probe scope={{ businessId: "A", query: "2026-Q2" }} loader={c.loader} />);
    expect(text("data")).toBe("none");
  });
  it("a request that was in flight when the scope became disabled (e.g. sign-out) is aborted and its late result is dropped", async () => {
    const c = makeController();
    const { rerender } = render(<Probe scope={{ businessId: "A", workspaceKey: "u:w" }} loader={c.loader} />);
    const pending = c.last("A");
    rerender(<Probe scope={{ businessId: null }} loader={c.loader} />);
    expect(pending.signal.aborted).toBe(true);
    await act(async () => pending.resolve(BIZ.A));
    expect(text("status")).toBe("idle"); expect(text("data")).toBe("none");
  });
});
