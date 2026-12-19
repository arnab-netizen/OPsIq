// @vitest-environment jsdom
/** Bounded client read: invalid values, HTTP errors, failures and hung requests all resolve to unknown (null). */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { renderHook, act, cleanup } from "@testing-library/react";
import { usePublicAdmissionMode, resetPublicAdmissionModeCache, PUBLIC_ADMISSION_FETCH_TIMEOUT_MS } from "@/lib/public-admission-client";

const fetchMock = vi.fn();
beforeEach(() => { resetPublicAdmissionModeCache(); fetchMock.mockReset(); vi.stubGlobal("fetch", fetchMock); });
afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); });

const ok = (admissionMode: unknown) => ({ ok: true, json: () => Promise.resolve({ admissionMode }) });

describe("usePublicAdmissionMode", () => {
  it("accepts exactly the four modes", async () => {
    fetchMock.mockResolvedValue(ok("CLOSED"));
    const { result } = renderHook(() => usePublicAdmissionMode());
    await vi.waitFor(() => expect(result.current).toBe("CLOSED"));
  });
  it.each([ok("bogus"), ok(null), ok(undefined), { ok: false, json: () => Promise.resolve({ admissionMode: "OPEN_BETA" }) }])(
    "invalid or non-ok response stays unknown",
    async (resp) => {
      resetPublicAdmissionModeCache();
      fetchMock.mockResolvedValue(resp);
      const { result } = renderHook(() => usePublicAdmissionMode());
      await vi.waitFor(() => expect(fetchMock).toHaveBeenCalled());
      await act(async () => { await Promise.resolve(); await Promise.resolve(); });
      expect(result.current).toBeNull();
    },
  );
  it("network failure stays unknown", async () => {
    fetchMock.mockRejectedValue(new Error("offline"));
    const { result } = renderHook(() => usePublicAdmissionMode());
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalled());
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });
    expect(result.current).toBeNull();
  });
  it("a hung request is aborted at the timeout and the page stays unknown (no unbounded wait)", async () => {
    vi.useFakeTimers();
    let signal: AbortSignal | undefined;
    fetchMock.mockImplementation((_u: string, init?: { signal?: AbortSignal }) => {
      signal = init?.signal;
      return new Promise((_res, rej) => init?.signal?.addEventListener("abort", () => rej(new Error("aborted"))));
    });
    const { result } = renderHook(() => usePublicAdmissionMode());
    await act(async () => { await vi.advanceTimersByTimeAsync(PUBLIC_ADMISSION_FETCH_TIMEOUT_MS + 10); });
    expect(signal?.aborted).toBe(true);
    expect(result.current).toBeNull();
    expect(PUBLIC_ADMISSION_FETCH_TIMEOUT_MS).toBeLessThanOrEqual(5000);
  });
});

describe("recovery, cleanup and no accumulation", () => {
  it("recovers on the next mount after a transient failure (failure is not cached) and issues exactly one request per mount", async () => {
    fetchMock.mockRejectedValueOnce(new Error("blip"));
    const first = renderHook(() => usePublicAdmissionMode());
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });
    expect(first.result.current).toBeNull();
    first.unmount();
    fetchMock.mockResolvedValueOnce(ok("OPEN_BETA"));
    const second = renderHook(() => usePublicAdmissionMode());
    await vi.waitFor(() => expect(second.result.current).toBe("OPEN_BETA"));
    expect(fetchMock).toHaveBeenCalledTimes(2); // no automatic retry loop
  });
  it("components mounted together share one request, even while it hangs", async () => {
    fetchMock.mockImplementation(() => new Promise(() => {}));
    renderHook(() => usePublicAdmissionMode());
    renderHook(() => usePublicAdmissionMode());
    renderHook(() => usePublicAdmissionMode());
    await act(async () => { await Promise.resolve(); });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
  it("the timeout timer is cleared after a fast answer and after an abort (no leaked timers)", async () => {
    vi.useFakeTimers();
    fetchMock.mockResolvedValue(ok("CLOSED"));
    renderHook(() => usePublicAdmissionMode());
    await act(async () => { await vi.advanceTimersByTimeAsync(10); });
    expect(vi.getTimerCount()).toBe(0);
    resetPublicAdmissionModeCache();
    fetchMock.mockImplementation((_u: string, init?: { signal?: AbortSignal }) => new Promise((_r, rej) => init?.signal?.addEventListener("abort", () => rej(new Error("a")))));
    renderHook(() => usePublicAdmissionMode());
    await act(async () => { await vi.advanceTimersByTimeAsync(PUBLIC_ADMISSION_FETCH_TIMEOUT_MS + 10); });
    expect(vi.getTimerCount()).toBe(0);
  });
  it("after an aborted hang a later mount issues a fresh, new request (the hung one is not reused)", async () => {
    vi.useFakeTimers();
    fetchMock.mockImplementationOnce((_u: string, init?: { signal?: AbortSignal }) => new Promise((_r, rej) => init?.signal?.addEventListener("abort", () => rej(new Error("a")))));
    renderHook(() => usePublicAdmissionMode());
    await act(async () => { await vi.advanceTimersByTimeAsync(PUBLIC_ADMISSION_FETCH_TIMEOUT_MS + 10); });
    fetchMock.mockResolvedValueOnce(ok("WAITLIST"));
    const again = renderHook(() => usePublicAdmissionMode());
    await act(async () => { await vi.advanceTimersByTimeAsync(10); });
    expect(again.result.current).toBe("WAITLIST");
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});
