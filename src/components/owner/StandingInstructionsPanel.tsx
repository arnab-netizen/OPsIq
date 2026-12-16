"use client";

/**
 * What OpsIQ may do on the owner's behalf without asking. Presentation only: the server enforces owner authority,
 * workspace/business scope, validation and audit (/api/owner/standing-instructions).
 */
import { useCallback, useEffect, useState } from "react";
import { Badge, Button, Input } from "@/ui/primitives";
import { idempotentFetch } from "@/lib/client-idempotency";
import { APPROVAL_RISK_CLASSES } from "@/domain/owner-mode/approval-memory";

type Instruction = { id: string; scope: string; allowedActionTypes: string[]; forbiddenActionTypes: string[]; maxAmount: number | null; riskClass: string; status: string; effectiveStatus?: string; validUntil: string | null };
const list = (v: string) => v.split(",").map((x) => x.trim()).filter(Boolean);

export function StandingInstructionsPanel({ businessId }: { businessId?: string | null }) {
  const [rows, setRows] = useState<Instruction[]>([]);
  const [f, setF] = useState<Record<string, string>>({ riskClass: "low" });
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const load = useCallback(async () => {
    const res = await fetch("/api/owner/standing-instructions").catch(() => null);
    if (res?.ok) setRows(((await res.json()) as { instructions?: Instruction[] }).instructions ?? []);
  }, []);
  // eslint-disable-next-line react-hooks/set-state-in-effect -- fetch-on-mount
  useEffect(() => { void load(); }, [load]);

  async function save() {
    setBusy(true); setError(null);
    try {
      const res = await idempotentFetch("standing-instruction", "/api/owner/standing-instructions", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...(businessId ? { businessId } : {}), scope: f.scope, riskClass: f.riskClass, allowedActionTypes: list(f.allowed ?? ""), forbiddenActionTypes: list(f.forbidden ?? ""), ...(f.maxAmount?.trim() ? { maxAmount: Number(f.maxAmount) } : {}), ...(f.validUntil ? { validUntil: new Date(`${f.validUntil}T23:59:59`).toISOString() } : {}) }),
      });
      if (!res.ok) setError("Could not save. Only an owner can set a standing instruction; check every field.");
      else { setF({ riskClass: "low" }); await load(); }
    } catch { setError("Could not save. Try again."); } finally { setBusy(false); }
  }

  async function revoke(id: string) {
    setBusy(true); setError(null);
    try {
      const res = await idempotentFetch(`standing-revoke-${id}`, `/api/owner/standing-instructions/${id}/revoke`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({}) });
      if (!res.ok) setError("Could not revoke. Only an owner can withdraw a standing instruction.");
      else await load();
    } catch { setError("Could not revoke. Try again."); } finally { setBusy(false); }
  }

  return (
    <section aria-labelledby="standing-h" className="mt-6">
      <h2 id="standing-h" className="text-lg font-semibold">What OpsIQ may do without asking you</h2>
      <p className="text-sm text-muted-foreground">Anything not allowed here, over the limit, or forbidden still comes to you for a decision.</p>
      <ul className="mt-3 space-y-2">
        {rows.map((r) => (
          <li key={r.id} className="rounded border p-2 text-sm">
            <strong>{r.scope}</strong> <Badge variant="muted-accessible">{r.effectiveStatus ?? r.status}</Badge> <Badge variant="default-accessible">risk {r.riskClass}</Badge>
            <div>Allowed: {r.allowedActionTypes.join(", ") || "—"} · Never: {r.forbiddenActionTypes.join(", ") || "—"} · Up to: {r.maxAmount ?? "no limit set"}{r.validUntil ? ` · Until: ${r.validUntil.slice(0, 10)}` : ""}</div>
            {(r.effectiveStatus ?? r.status) === "active" ? <Button disabled={busy} onClick={() => revoke(r.id)}>Revoke {r.scope}</Button> : null}
          </li>
        ))}
        {rows.length === 0 ? <li className="text-sm text-muted-foreground">No standing instructions yet: every approval comes to you.</li> : null}
      </ul>
      <div className="mt-3 grid gap-2 sm:grid-cols-2">
        <Input aria-label="Scope" placeholder="Scope (e.g. finance.routine)" value={f.scope ?? ""} onChange={(e) => { const val = e.target.value; setF((v) => ({ ...v, scope: val })); }} />
        <Input aria-label="Allowed actions" placeholder="Allowed actions (comma-separated)" value={f.allowed ?? ""} onChange={(e) => { const val = e.target.value; setF((v) => ({ ...v, allowed: val })); }} />
        <Input aria-label="Forbidden actions" placeholder="Never allowed (comma-separated)" value={f.forbidden ?? ""} onChange={(e) => { const val = e.target.value; setF((v) => ({ ...v, forbidden: val })); }} />
        <Input aria-label="Maximum amount" placeholder="Maximum amount (optional)" inputMode="decimal" value={f.maxAmount ?? ""} onChange={(e) => { const val = e.target.value; setF((v) => ({ ...v, maxAmount: val })); }} />
        <Input aria-label="Valid until" type="date" value={f.validUntil ?? ""} onChange={(e) => { const val = e.target.value; setF((v) => ({ ...v, validUntil: val })); }} />
        <select aria-label="Risk class" className="border rounded px-2" value={f.riskClass} onChange={(e) => { const val = e.target.value; setF((v) => ({ ...v, riskClass: val })); }}>
          {APPROVAL_RISK_CLASSES.map((x) => <option key={x} value={x}>risk: {x}</option>)}
        </select>
      </div>
      <div className="mt-2 flex items-center gap-3">
        <Button disabled={busy || !f.scope?.trim()} onClick={save}>Save standing instruction</Button>
        {error ? <span role="alert" className="text-sm text-red-700">{error}</span> : null}
        <a href="/api/owner/memory-export" download className="text-sm text-[var(--primary-text)] underline underline-offset-2 hover:no-underline">Download what OpsIQ remembers (JSON)</a>
      </div>
    </section>
  );
}
