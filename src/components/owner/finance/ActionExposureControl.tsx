"use client";
/**
 * Owner control for the financial exposure of one governed action: shows the figure, where it came from, its currency, which delegated and
 * standing ceilings apply, and — when something blocks execution — why and what to do. All decisions are made by the server
 * (/api/owner/action-exposure); this component only displays that view and submits the owner's figure.
 */
import { useEffect, useState } from "react";
import { Button, Input } from "@/ui/primitives";

interface Block { code: string; message: string; resolution: string }
interface View {
  currency: string; exposureCents: string | null; source: string; recordedAt: string | null;
  delegatedCeilings: Array<{ userId: string; maxAmountCents: string; comparable: boolean; scope: string }>;
  standingCeilings: Array<{ instructionId: string; scope: string; maxAmount: number | null; withinCeiling: boolean | null }>;
  latestApproval: { status: string } | null;
  blocked: Block[];
}

/** Accept only a well-formed server view; anything else renders nothing rather than a broken control. */
function isView(v: unknown): v is View {
  const x = v as Partial<View> | null;
  return !!x && typeof x.currency === "string" && Array.isArray(x.blocked) && Array.isArray(x.standingCeilings) && Array.isArray(x.delegatedCeilings);
}

const money = (cents: string, currency: string) => `${currency} ${(Number(cents) / 100).toFixed(2)}`;
const SOURCE_LABEL: Record<string, string> = { owner_recorded: "recorded by you", task_cost_estimate: "from the task's cost estimate", not_established: "not recorded yet" };

export function ActionExposureControl({ kind, actionId, disabled }: { kind: "finance" | "budget"; actionId: string; disabled?: boolean }) {
  const [view, setView] = useState<View | null>(null);
  const [value, setValue] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let alive = true;
    void fetch(`/api/owner/action-exposure?actionId=${encodeURIComponent(actionId)}`)
      .then((res) => (res.ok ? res.json() : null))
      .then((body) => { if (alive && isView(body)) setView(body); })
      .catch(() => undefined);
    return () => { alive = false; };
  }, [actionId]);

  async function save() {
    setBusy(true); setError(null);
    try {
      const res = await fetch("/api/owner/action-exposure", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ kind, actionId, exposure: value.trim() }) });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) { setError(typeof body?.error === "string" ? body.error : "The exposure could not be saved."); return; }
      if (isView(body?.view)) setView(body.view);
      setValue("");
    } finally { setBusy(false); }
  }

  if (!view) return null;
  return (
    <div className="mt-2 text-xs" data-testid="action-exposure">
      <div>
        <strong>Financial exposure:</strong>{" "}
        {view.exposureCents === null ? "not recorded" : money(view.exposureCents, view.currency)}{" "}
        <span className="text-muted-foreground">({SOURCE_LABEL[view.source] ?? view.source}; currency {view.currency})</span>
      </div>
      {view.standingCeilings.map((c) => (
        <div key={c.instructionId} className="text-muted-foreground">
          Standing instruction “{c.scope}”{c.maxAmount != null ? `: up to ${view.currency} ${c.maxAmount.toFixed(2)}` : ""}{c.withinCeiling === false ? " — this exposure is above it" : ""}
        </div>
      ))}
      {view.delegatedCeilings.map((c) => (
        <div key={c.userId} className="text-muted-foreground">
          Delegated approval up to {money(c.maxAmountCents, view.currency)} ({c.scope === "this_business" ? "this business" : "all businesses"}){c.comparable ? "" : " — not comparable across currencies"}
        </div>
      ))}
      {view.latestApproval && <div className="text-muted-foreground">Latest approval request: {view.latestApproval.status.toLowerCase()}</div>}
      {view.blocked.map((b) => (
        <p key={b.code} className="mt-1" style={{ color: "#b45309" }} data-testid={`action-exposure-blocked-${b.code}`}>{b.message} {b.resolution}</p>
      ))}
      {!disabled && (
        <div className="flex gap-2 items-center mt-1">
          <Input aria-label={`Exposure in ${view.currency}`} inputMode="decimal" placeholder={`Amount in ${view.currency}`} value={value} onChange={(e: { target: { value: string } }) => setValue(e.target.value)} />
          <Button onClick={() => void save()} disabled={busy || value.trim() === ""}>{view.exposureCents === null ? "Record exposure" : "Correct exposure"}</Button>
        </div>
      )}
      {error && <p role="alert" className="mt-1" style={{ color: "#b91c1c" }}>{error}</p>}
    </div>
  );
}
