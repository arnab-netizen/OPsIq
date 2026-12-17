"use client";

import { useEffect, useRef, useState } from "react";

export interface LinkParams { token: string | null; setup: boolean }

/**
 * One-time link credentials travel in the URL FRAGMENT (never sent to servers, access logs, Referer headers or error
 * reports). Links issued before the fragment format used `?token=`; both are read once, then removed from the address
 * bar and history entry. The value is cached in a ref so React StrictMode's double effect cannot lose it after the
 * first run has stripped the URL. `checked` is false until the browser-only read has happened.
 */
export function useLinkToken(): LinkParams & { checked: boolean } {
  const cache = useRef<LinkParams | null>(null);
  const [state, setState] = useState<(LinkParams & { checked: boolean })>({ token: null, setup: false, checked: false });
  useEffect(() => {
    if (!cache.current) {
      const hash = new URLSearchParams(window.location.hash.replace(/^#/, ""));
      const query = new URLSearchParams(window.location.search);
      const token = hash.get("token") ?? query.get("token");
      cache.current = { token, setup: (hash.get("setup") ?? query.get("setup")) === "1" };
      if (token) window.history.replaceState(null, "", window.location.pathname);
    }
    // eslint-disable-next-line react-hooks/set-state-in-effect -- the fragment exists only in the browser, after mount
    setState({ ...cache.current, checked: true });
  }, []);
  return state;
}
