import { useEffect, useState } from "react";
import { useBusinessScopedData, type BusinessScope } from "@/lib/business-scope/use-business-scoped-data";

export interface Payload { businessId: string; currency: string; amount: number; customer: string }

export const BIZ: Record<string, Payload> = {
  A: { businessId: "A", currency: "USD", amount: 1111, customer: "Alpha Plumbing Customer" },
  B: { businessId: "B", currency: "GBP", amount: 2222, customer: "Bravo Bakery Customer" },
  C: { businessId: "C", currency: "EUR", amount: 3333, customer: "Charlie Cafe Customer" },
};

export interface Deferred<T> { promise: Promise<T>; resolve: (v: T) => void; reject: (e: unknown) => void; signal: AbortSignal; scope: BusinessScope }

/** Controlled request ordering: every loader call becomes an explicit, individually resolvable deferred. */
export function makeController() {
  const calls: Deferred<Payload>[] = [];
  const loader = (signal: AbortSignal, scope: BusinessScope) => {
    let resolve!: (v: Payload) => void; let reject!: (e: unknown) => void;
    const promise = new Promise<Payload>((res, rej) => { resolve = res; reject = rej; });
    calls.push({ promise, resolve, reject, signal, scope });
    return promise;
  };
  return {
    loader,
    calls,
    forBusiness: (id: string) => calls.filter((c) => c.scope.businessId === id),
    last: (id: string) => { const l = calls.filter((c) => c.scope.businessId === id); return l[l.length - 1]; },
  };
}

export interface RenderRecord { selected: string | null; shown: Payload | null; status: string }

/** Consumer of the shared hook; records EVERY render so tests can assert no intermediate stale render. */
export function Scoped({ businessId, loader, log, enabled = true }: {
  businessId: string | null;
  loader: (s: AbortSignal, sc: BusinessScope) => Promise<Payload>;
  log: RenderRecord[];
  enabled?: boolean;
}) {
  const r = useBusinessScopedData<Payload>({ businessId }, loader, { enabled });
  log.push({ selected: businessId, shown: r.data, status: r.status });
  return (
    <div>
      <span data-testid="status">{r.status}</span>
      <span data-testid="data">{r.data ? `${r.data.businessId}|${r.data.currency}|${r.data.amount}|${r.data.customer}` : "none"}</span>
      <button onClick={r.reload}>retry</button>
    </div>
  );
}

/** The ORIGINAL (pre-fix) page pattern: fetch effect with a cancelled flag, but state is never cleared or gated. */
export function LegacyUngated({ businessId, loader, log }: { businessId: string; loader: (s: AbortSignal, sc: BusinessScope) => Promise<Payload>; log: RenderRecord[] }) {
  const [data, setData] = useState<Payload | null>(null);
  useEffect(() => {
    let cancelled = false;
    const c = new AbortController();
    loader(c.signal, { businessId }).then((d) => { if (!cancelled) setData(d); }, () => {});
    return () => { cancelled = true; c.abort(); };
  }, [businessId, loader]);
  log.push({ selected: businessId, shown: data, status: data ? "ready" : "loading" });
  return <span data-testid="data">{data ? `${data.businessId}|${data.currency}|${data.amount}` : "none"}</span>;
}

/** Assertion used by every scenario: at no render was another business's data shown. */
export function mismatches(log: RenderRecord[]): RenderRecord[] {
  return log.filter((r) => r.shown !== null && r.shown.businessId !== r.selected);
}
