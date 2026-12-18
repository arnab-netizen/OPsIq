"use client";

/**
 * Display-only admission mode for public pages that are statically generated (resources, calculators, the
 * shared header). Components mounted together share one in-flight request to the same /api/auth/beta-status the
 * signup form reads; the answer is not kept afterwards, so a page opened later (client-side navigation in a tab
 * that stayed open across an admission-mode change) re-reads the current mode instead of a stale one.
 *
 * Bounded: the request is aborted after PUBLIC_ADMISSION_FETCH_TIMEOUT_MS. A hung or slow response used to leave the
 * page waiting for as long as the browser/proxy allowed; it now resolves to null (mode unknown), which renders the
 * mode-neutral presentation with a working link. Only the four known mode strings are accepted from the response;
 * anything else (invalid value, wrong shape, HTTP error, network failure, timeout) is null. Null is never mapped to a
 * specific mode: see src/domain/beta/public-presentation.ts.
 */
import { useEffect, useState } from "react";
import { resolvePublicAdmissionKind } from "@/domain/beta/public-presentation";

export const PUBLIC_ADMISSION_FETCH_TIMEOUT_MS = 4000;

let cached: Promise<string | null> | null = null;

function fetchModeOnce(): Promise<string | null> {
  if (!cached) {
    const controller = typeof AbortController === "function" ? new AbortController() : null;
    const timer = controller ? setTimeout(() => controller.abort(), PUBLIC_ADMISSION_FETCH_TIMEOUT_MS) : null;
    const request: Promise<string | null> = Promise.resolve()
      .then(() => fetch("/api/auth/beta-status", controller ? { signal: controller.signal } : undefined))
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        const mode = data?.admissionMode;
        return resolvePublicAdmissionKind(mode) === "UNRESOLVED" ? null : (mode as string);
      })
      .catch(() => null)
      .finally(() => {
        if (timer) clearTimeout(timer);
        if (cached === request) cached = null;
      });
    cached = request;
  }
  return cached;
}

/** Test seam: forget the cached answer. */
export function resetPublicAdmissionModeCache(): void {
  cached = null;
}

export function usePublicAdmissionMode(initial: string | null = null): string | null {
  const [mode, setMode] = useState<string | null>(initial);
  useEffect(() => {
    if (initial !== null) return;
    let cancelled = false;
    void fetchModeOnce().then((m) => {
      if (!cancelled) setMode(m);
    });
    return () => {
      cancelled = true;
    };
  }, [initial]);
  return mode;
}
