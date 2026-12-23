"use client";

/**
 * useBusinessScopedData — the one shared mechanism that guarantees a business-scoped page never renders
 * another business's data under the currently selected business (A-06).
 *
 * Invariant (enforced at RENDER time, not by an effect that clears state afterwards):
 *   data is returned only when the scope it was fetched for equals the scope selected now.
 * Because the comparison happens while rendering, there is no intermediate render, paint or hydration pass in
 * which the previous business's figures, currency or names are visible: the first render after a switch already
 * reports `loading` with `data: null`.
 *
 * Acceptance rule for every response (deterministic): a response is committed only if
 *   1. its request was not aborted, AND
 *   2. its request generation is still the latest one issued by this hook instance.
 * Generation (not business id) is what rejects an obsolete response, so A -> B -> A, repeated selection of the same
 * business, and refresh overlap are all handled: two requests for the same business belong to different generations.
 * Success AND failure of an obsolete request are both ignored, so a late error can never replace the current state.
 *
 * Deliberately no cache: nothing from a previous scope is ever reused as placeholder data. `reload()` keeps showing
 * the current scope's own result while it refreshes (`refreshing: true`), which is the only data ever kept on screen.
 *
 * Not a data layer: no global store, no provider. It reuses the existing ActiveBusinessContext for selection and
 * never replaces server-side authorization (every endpoint still validates workspace/business/membership itself).
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

export interface BusinessScope {
  /** Selected business, or null when none is selected (hook stays idle). */
  businessId: string | null;
  /** Signed-in account / workspace identity when the caller has it; a change invalidates the result. */
  workspaceKey?: string | null;
  /** Location or other restricted scope, when the surface is location-restricted. */
  locationId?: string | null;
  /** Any query parameter that changes what the response means (period, filter, page). */
  query?: string | number | boolean | null;
}

export type BusinessScopedStatus = "idle" | "loading" | "ready" | "error";

export interface BusinessScopedResult<T> {
  status: BusinessScopedStatus;
  /** Present only when it was fetched for exactly the current scope. Never another business's data. */
  data: T | null;
  /** Present only when the failure belongs to the current scope. */
  error: unknown;
  /**
   * The last SUCCESSFUL result for exactly this scope, kept when a later reload of the same scope fails, so a page may keep showing
   * that business's own prior content next to a visible error. Never another scope's result. Null before any success.
   */
  lastGood: T | null;
  /** True while a refresh of the current scope's existing result is in flight. */
  refreshing: boolean;
  /** Re-request the current scope (retry or refresh). */
  reload: () => void;
  /** The scope key the visible result belongs to, for tests and diagnostics (never shown to people). */
  resultScopeKey: string | null;
}

type Outcome<T> = { ok: true; data: T } | { ok: false; error: unknown };
interface Entry<T> { key: string; token: number; outcome: Outcome<T> }

/** Stable, collision-free scope identity. JSON array keeps field boundaries unambiguous. */
export function businessScopeKey(scope: BusinessScope): string | null {
  if (!scope.businessId) return null;
  return JSON.stringify([scope.workspaceKey ?? null, scope.businessId, scope.locationId ?? null, scope.query ?? null]);
}

export interface BusinessScopedOptions {
  /** Set false to hold the request (for example while the shared business context is still loading). */
  enabled?: boolean;
}

export function useBusinessScopedData<T>(
  scope: BusinessScope,
  loader: (signal: AbortSignal, scope: BusinessScope) => Promise<T>,
  options: BusinessScopedOptions = {},
): BusinessScopedResult<T> {
  const enabled = options.enabled !== false;
  const key = businessScopeKey(scope);
  const [entry, setEntry] = useState<Entry<T> | null>(null);
  const [good, setGood] = useState<{ key: string; data: T } | null>(null);
  const [reloadToken, setReloadToken] = useState(0);
  const generation = useRef(0);
  const loaderRef = useRef(loader);
  const scopeRef = useRef(scope);
  useEffect(() => {
    loaderRef.current = loader;
    scopeRef.current = scope;
  });

  const active = enabled && key !== null;

  useEffect(() => {
    if (!active || key === null) return;
    const myGeneration = ++generation.current;
    const controller = new AbortController();
    const token = reloadToken;
    loaderRef.current(controller.signal, scopeRef.current).then(
      (data) => {
        if (controller.signal.aborted || generation.current !== myGeneration) return;
        setGood({ key, data });
        setEntry({ key, token, outcome: { ok: true, data } });
      },
      (error: unknown) => {
        if (controller.signal.aborted || generation.current !== myGeneration) return;
        setEntry({ key, token, outcome: { ok: false, error } });
      },
    );
    return () => {
      controller.abort();
    };
  }, [active, key, reloadToken]);

  const reload = useCallback(() => setReloadToken((n) => n + 1), []);

  // Render-time scope check: this is what removes the intermediate stale render.
  const current = active && entry && entry.key === key ? entry : null;
  const lastGood = active && good && good.key === key ? good.data : null;
  return useMemo<BusinessScopedResult<T>>(() => {
    if (!active) return { status: "idle", data: null, lastGood: null, error: null, refreshing: false, reload, resultScopeKey: null };
    if (!current) return { status: "loading", data: null, lastGood, error: null, refreshing: false, reload, resultScopeKey: null };
    const refreshing = current.token !== reloadToken;
    return current.outcome.ok
      ? { status: "ready", data: current.outcome.data, lastGood: current.outcome.data, error: null, refreshing, reload, resultScopeKey: current.key }
      : { status: "error", data: null, lastGood, error: current.outcome.error, refreshing, reload, resultScopeKey: current.key };
  }, [active, current, lastGood, reloadToken, reload]);
}
