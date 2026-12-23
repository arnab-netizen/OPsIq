"use client";

/**
 * withBusinessScopeReset — safety net for large business-scoped pages whose many state variables cannot all be
 * moved onto useBusinessScopedData at once (A-06).
 *
 * The page body is mounted with `key = selected business`. React discards the whole previous instance when the key
 * changes, so the first render for the new business starts from the page's initial state: no previous-business
 * state, closure, in-flight response (the old instance's effects are cleaned up) or open draft can survive the
 * switch. This is an invariant of component identity, not an effect that clears state afterwards.
 *
 * Consequence (by design, recorded in the A-06 coverage matrix): an open dialog or unsaved draft in the page body is
 * discarded on a switch instead of being retargeted. A page that must preserve drafts uses useBusinessBinding.
 * Pages keep their own initial loading state; pages that render an empty state before their first fetch should move
 * to useBusinessScopedData, which reports `loading` at the first render.
 */
import type { ComponentType } from "react";
import { useActiveBusiness } from "@/context/active-business-context";

export function withBusinessScopeReset<P extends object>(Body: ComponentType<P>): ComponentType<P> {
  function BusinessScopedPage(props: P) {
    const { activeBusinessId } = useActiveBusiness();
    return <Body key={activeBusinessId ?? "no-business"} {...props} />;
  }
  BusinessScopedPage.displayName = `withBusinessScopeReset(${Body.displayName ?? Body.name ?? "Page"})`;
  return BusinessScopedPage;
}
