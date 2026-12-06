import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { idempotentFetch } from "@/lib/client-idempotency";

const keyOf = (call: unknown[]) => new Headers((call[1] as RequestInit).headers).get("idempotency-key");

describe("idempotentFetch", () => {
  const ok = () => new Response("{}");
  const fail = () => new Response("{}", { status: 503 });
  const f = vi.fn(async () => fail());
  beforeEach(() => { vi.stubGlobal("fetch", f); f.mockReset(); f.mockImplementation(async () => fail()); vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

  it("reuses one key when the same operation is re-submitted after a failure or in flight (retry / double click)", async () => {
    await idempotentFetch("clients", "/api/clients", { method: "POST", body: '{"n":1}' });
    await idempotentFetch("clients", "/api/clients", { method: "POST", body: '{"n":1}' });
    expect(keyOf(f.mock.calls[0])).toBe(keyOf(f.mock.calls[1]));
  });
  it("a successful operation consumes its key: an intentional identical submission afterwards is a new operation", async () => {
    f.mockImplementation(async () => ok());
    await idempotentFetch("clients", "/api/clients", { method: "POST", body: '{"n":1}' });
    await idempotentFetch("clients", "/api/clients", { method: "POST", body: '{"n":1}' });
    expect(keyOf(f.mock.calls[0])).not.toBe(keyOf(f.mock.calls[1]));
    const fd = new FormData();
    await idempotentFetch("e", "/api/e", { method: "POST", body: fd });
    await idempotentFetch("e", "/api/e", { method: "POST", body: fd });
    expect(keyOf(f.mock.calls[2])).not.toBe(keyOf(f.mock.calls[3]));
  });
  it("a network error keeps the key so the retry is deduplicated", async () => {
    f.mockImplementation(async () => { throw new TypeError("network"); });
    await idempotentFetch("clients", "/api/clients", { method: "POST", body: "z" }).catch(() => undefined);
    await idempotentFetch("clients", "/api/clients", { method: "POST", body: "z" }).catch(() => undefined);
    expect(keyOf(f.mock.calls[0])).toBe(keyOf(f.mock.calls[1]));
  });
  it("gives distinct operations (different payload, URL or prefix) distinct keys", async () => {
    await idempotentFetch("clients", "/api/clients", { method: "POST", body: '{"n":1}' });
    await idempotentFetch("clients", "/api/clients", { method: "POST", body: '{"n":2}' });
    await idempotentFetch("leads", "/api/leads", { method: "POST", body: '{"n":1}' });
    const ks = f.mock.calls.map(keyOf);
    expect(new Set(ks).size).toBe(3);
  });
  it("does not reuse a key after the 30s window", async () => {
    await idempotentFetch("clients", "/api/clients", { method: "POST", body: "x" });
    vi.advanceTimersByTime(31_000);
    await idempotentFetch("clients", "/api/clients", { method: "POST", body: "x" });
    expect(keyOf(f.mock.calls[0])).not.toBe(keyOf(f.mock.calls[1]));
  });
  it("keys a FormData body by object identity and preserves other headers", async () => {
    const fd = new FormData();
    await idempotentFetch("evidence", "/api/evidence", { method: "POST", body: fd, headers: { "x-a": "1" } });
    await idempotentFetch("evidence", "/api/evidence", { method: "POST", body: fd });
    await idempotentFetch("evidence", "/api/evidence", { method: "POST", body: new FormData() });
    const ks = f.mock.calls.map(keyOf);
    expect(ks[0]).toBe(ks[1]);
    expect(ks[2]).not.toBe(ks[0]);
    expect(new Headers((f.mock.calls[0][1] as RequestInit).headers).get("x-a")).toBe("1");
  });
});
