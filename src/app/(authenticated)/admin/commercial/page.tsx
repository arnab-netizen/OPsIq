"use client";

/**
 * /admin/commercial -- genuine external customer baseline, phone-first. Counts only operator-verified external accounts;
 * everything else (internal, QA, acceptance, trial, unclassified) is shown but excluded. Engineering results are not here.
 */
import { useEffect, useState } from "react";
import { Badge, Button, LoadingState } from "@/ui/primitives";
import { GovernedEmptyState } from "@/components/ui/GovernedEmptyState";

const CLASSES = ["INTERNAL", "QA", "ACCEPTANCE", "TRIAL", "EXTERNAL_CONFIRMED"] as const;
type Cls = (typeof CLASSES)[number];
interface Account { userId: string; emailHint: string; createdAt: string; classification: Cls | "UNCLASSIFIED"; businesses: number; sessions: number }
interface View {
  asOf: string; registeredAccounts: number; excludedFromCommercialMetrics: number;
  byClassification: Record<string, number>;
  genuineExternal: { registeredUsers: number; customerBusinesses: number; qualifiedProspects: number; activations: number; retained: number; paying: number };
  definitions: Record<string, string>; accounts: Account[];
}

const TILES: Array<[keyof View["genuineExternal"], string]> = [
  ["registeredUsers", "Genuine registered users"], ["customerBusinesses", "Customer businesses"], ["qualifiedProspects", "Qualified prospects"],
  ["activations", "Genuine activations"], ["retained", "Retained customers"], ["paying", "Paying customers"],
];

export default function CommercialBaselinePage() {
  const [view, setView] = useState<View | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<Record<string, string>>({});
  const [basis, setBasis] = useState<Record<string, string>>({});
  const [reloadKey, setReloadKey] = useState(0);
  useEffect(() => {
    let alive = true;
    fetch("/api/admin/commercial-baseline")
      .then(async (res) => {
        if (!res.ok) throw new Error(res.status === 403 ? "You do not have access to customer administration." : "Could not load the commercial baseline.");
        return (await res.json()) as View;
      })
      .then((v) => { if (alive) { setView(v); setError(null); } })
      .catch((e: unknown) => { if (alive) setError(e instanceof Error ? e.message : "Could not load the commercial baseline."); });
    return () => { alive = false; };
  }, [reloadKey]);

  async function classify(userId: string, classification: Cls) {
    const res = await fetch("/api/admin/commercial-baseline", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ userId, classification, basis: basis[userId] ?? "" }),
    });
    const body = await res.json().catch(() => null);
    setNotice((n) => ({ ...n, [userId]: res.ok ? "Recorded." : (body?.error?.message ?? "Enter how this was verified (at least 5 characters).") }));
    if (res.ok) setReloadKey((k) => k + 1);
  }

  if (error) return <div className="p-4"><p role="alert">{error}</p></div>;
  if (!view) return <LoadingState />;
  if (view.registeredAccounts === 0) return <GovernedEmptyState reason="no_data" />;

  return (
    <div className="space-y-6 p-4 sm:p-6" data-testid="commercial-baseline">
      <div>
        <h1 className="text-2xl font-bold sm:text-3xl">Genuine customers</h1>
        <p className="text-sm text-gray-600">Only operator-verified external accounts count. Internal, QA, acceptance, trial and unclassified accounts are excluded. Engineering results are not shown here.</p>
      </div>
      <section className="grid grid-cols-2 gap-3 sm:grid-cols-3" aria-label="Genuine external customer measures">
        {TILES.map(([key, label]) => (
          <div key={key} className="rounded border border-border p-3" data-testid={`tile-${key}`}>
            <p className="text-xs text-gray-600">{label}</p>
            <p className="text-3xl font-semibold">{view.genuineExternal[key]}</p>
            <p className="mt-1 text-[11px] text-gray-500">{view.definitions[key]}</p>
          </div>
        ))}
      </section>
      <p className="text-sm" data-testid="excluded-note">
        {view.registeredAccounts} accounts registered; <strong>{view.excludedFromCommercialMetrics}</strong> excluded from commercial measures
        ({Object.entries(view.byClassification).filter(([, n]) => n > 0).map(([k, n]) => `${k.toLowerCase()} ${n}`).join(", ")}).
      </p>
      <section className="space-y-3" aria-label="Account provenance">
        <h2 className="text-lg font-semibold">Account provenance</h2>
        {view.accounts.map((a) => (
          <div key={a.userId} className="space-y-2 rounded border border-border p-3" data-testid="account-row">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-sm">{a.emailHint} · {new Date(a.createdAt).toLocaleDateString()} · {a.sessions} active day(s)</span>
              <Badge>{a.classification === "UNCLASSIFIED" ? "Unclassified (excluded)" : a.classification}</Badge>
            </div>
            <input aria-label={`How verified: ${a.emailHint}`} className="w-full rounded border border-border bg-background p-2 text-sm" placeholder="How you verified this (required)" value={basis[a.userId] ?? ""}
              onChange={(e) => { const v = e.target.value; setBasis((b) => ({ ...b, [a.userId]: v })); }} />
            <div className="flex flex-wrap gap-2">
              {CLASSES.map((c) => (
                <Button key={c} type="button" onClick={() => void classify(a.userId, c)} disabled={a.classification === c}>{c === "EXTERNAL_CONFIRMED" ? "External (verified)" : c.charAt(0) + c.slice(1).toLowerCase()}</Button>
              ))}
            </div>
            {notice[a.userId] && <p role="status" className="text-sm">{notice[a.userId]}</p>}
          </div>
        ))}
      </section>
    </div>
  );
}
