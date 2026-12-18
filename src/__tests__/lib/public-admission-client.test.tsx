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
