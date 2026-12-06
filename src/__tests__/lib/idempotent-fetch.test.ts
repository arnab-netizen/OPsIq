import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const keyOf = (call: unknown[]) => new Headers((call[1] as RequestInit).headers).get("idempotency-key");
const ok = () => new Response("{}");
const status = (n: number) => new Response("{}", { status: n });
const post = (m: typeof import("@/lib/client-idempotency"), body = '{"n":1}') =>
  m.idempotentFetch("clients", "/api/clients", { method: "POST", body });

describe("idempotentFetch — unresolved operations keep their key; resolved ones consume it", () => {
  const f = vi.fn();
  let store: Record<string, string>;
  let m: typeof import("@/lib/client-idempotency");
  async function freshModule() { vi.resetModules(); m = await import("@/lib/client-idempotency"); }
  beforeEach(async () => {
    store = {};
    vi.stubGlobal("sessionStorage", { getItem: (k: string) => store[k] ?? null, setItem: (k: string, v: string) => { store[k] = v; } });
    vi.stubGlobal("fetch", f);
    f.mockReset();
    vi.useFakeTimers();
    await freshModule();
  });
  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

  it("response lost (network error): the retry reuses the key, even long after 30s and after a page refresh", async () => {
    f.mockRejectedValueOnce(new TypeError("network")).mockResolvedValue(ok());
    await post(m).catch(() => undefined);
    vi.advanceTimersByTime(10 * 60_000); // delayed retry, well beyond 30s
    await freshModule(); // page refresh: module state is gone, sessionStorage survives
    await post(m);
    expect(keyOf(f.mock.calls[0])).toBe(keyOf(f.mock.calls[1]));
  });

  it("retryable server responses (503, 429, 408) keep the key", async () => {
    f.mockResolvedValueOnce(status(503)).mockResolvedValueOnce(status(429)).mockResolvedValueOnce(status(408)).mockResolvedValue(ok());
    for (let i = 0; i < 4; i++) await post(m);
    const ks = f.mock.calls.map(keyOf);
    expect(new Set(ks).size).toBe(1);
  });

  it("a successful operation consumes its key: an identical submission afterwards is a new operation", async () => {
    f.mockResolvedValue(ok());
    await post(m); await post(m);
    expect(keyOf(f.mock.calls[0])).not.toBe(keyOf(f.mock.calls[1]));
  });

  it("a definitive refusal (400/403/409) ends the attempt: the next identical submission is a new attempt", async () => {
    f.mockResolvedValueOnce(status(403)).mockResolvedValue(ok());
    await post(m); await post(m);
    expect(keyOf(f.mock.calls[0])).not.toBe(keyOf(f.mock.calls[1]));
  });

  it("two in-flight identical submissions (double click) share one key; distinct payload/URL/prefix get distinct keys", async () => {
    f.mockImplementation(() => new Promise(() => undefined)); // never resolves: still unresolved
    void post(m); void post(m);
    void post(m, '{"n":2}');
    void m.idempotentFetch("leads", "/api/leads", { method: "POST", body: '{"n":1}' });
    const ks = f.mock.calls.map(keyOf);
    expect(ks[0]).toBe(ks[1]);
    expect(new Set(ks).size).toBe(3);
  });

  it("a duplicate's refusal while the original is still in flight does not consume the key", async () => {
    let finishFirst!: (r: Response) => void;
    f.mockImplementationOnce(() => new Promise<Response>((r) => { finishFirst = r; }))
      .mockResolvedValueOnce(status(400)) // server: "duplicate request in flight"
      .mockResolvedValue(ok());
    const first = post(m);
    await post(m);          // duplicate refused with 400 while the first is pending
    void post(m);           // a third click still shares the original key
    finishFirst(ok()); await first;
    expect(new Set(f.mock.calls.map(keyOf)).size).toBe(1);
  });

  it("an unresolved key expires with the 24h server record", async () => {
    f.mockRejectedValue(new TypeError("network"));
    await post(m).catch(() => undefined);
    vi.advanceTimersByTime(24 * 60 * 60_000 + 1000);
    await post(m).catch(() => undefined);
    expect(keyOf(f.mock.calls[0])).not.toBe(keyOf(f.mock.calls[1]));
  });

  it("FormData is keyed by object identity, keeps other headers, and is consumed on success", async () => {
    f.mockResolvedValue(ok());
    const fd = new FormData();
    await m.idempotentFetch("evidence", "/api/evidence", { method: "POST", body: fd, headers: { "x-a": "1" } });
    await m.idempotentFetch("evidence", "/api/evidence", { method: "POST", body: fd });
    await m.idempotentFetch("evidence", "/api/evidence", { method: "POST", body: new FormData() });
    const ks = f.mock.calls.map(keyOf);
    expect(ks[0]).not.toBe(ks[1]); // success consumed the first key
    expect(new Set(ks).size).toBe(3);
    expect(new Headers((f.mock.calls[0][1] as RequestInit).headers).get("x-a")).toBe("1");
  });
});
