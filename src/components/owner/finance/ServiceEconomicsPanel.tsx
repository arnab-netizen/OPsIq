"use client";

/**
 * Per-service economics for the owner's Finance page. Presentation only: the server computes contribution margin and
 * profit-per-hour (existing unit-economics domain), enforces OWNER_MANAGE/OWNER_VIEW, validates and audits.
 * The owner enters ONE figure set per service line (totals for the period); nothing is estimated here.
 */
import { useCallback, useEffect, useState } from "react";
import { Badge, Button, Input } from "@/ui/primitives";
import { idempotentFetch } from "@/lib/client-idempotency";

type Row = { serviceLine: string; revenue: number; directCost: number; contributionMargin: number; contributionMarginPct: number; profitPerLabourHour: number | null; profitPerMachineHour?: number | null; lossMaking: boolean };
const FIELDS = [
  ["revenue", "Revenue"], ["labourCost", "Labour cost"], ["materialCost", "Material cost"], ["deliveryCost", "Delivery cost"], ["reworkCost", "Rework cost"], ["refundCost", "Refunds given"], ["otherDirectCost", "Other direct cost"],
  ["labourHours", "Labour hours (optional)"], ["machineHours", "Machine hours (optional)"], ["deliveryKm", "Delivery km (optional)"],
] as const;

export function ServiceEconomicsPanel({ businessId, currency }: { businessId?: string | null; currency?: string }) {
  const [rows, setRows] = useState<Row[]>([]);
  const [serviceLine, setServiceLine] = useState("");
  const [values, setValues] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    const res = await fetch("/api/owner/finance/service-economics").catch(() => null);
    if (res?.ok) setRows((await res.json().catch(() => [])) as Row[]);
  }, []);
  // eslint-disable-next-line react-hooks/set-state-in-effect -- fetch-on-mount
  useEffect(() => { void load(); }, [load]);

  async function save() {
    setBusy(true); setError(null);
    const num = (k: string) => (values[k]?.trim() ? Number(values[k]) : undefined);
    const body = {
      ...(businessId ? { businessId } : {}),
      serviceLine,
      orders: [{ revenue: num("revenue") ?? 0, labourCost: num("labourCost"), materialCost: num("materialCost"), deliveryCost: num("deliveryCost"), reworkCost: num("reworkCost"), refundCost: num("refundCost"), otherDirectCost: num("otherDirectCost") }],
      ...(["labourHours", "machineHours", "deliveryKm"].some((k) => num(k) !== undefined) ? { usage: { labourHours: num("labourHours"), machineHours: num("machineHours"), deliveryKm: num("deliveryKm") } } : {}),
    };
    try {
      const res = await idempotentFetch("service-economics", "/api/owner/finance/service-economics", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
      if (!res.ok) setError("Could not save. Check the service name and that every figure is a non-negative number.");
      else { setServiceLine(""); setValues({}); await load(); }
    } catch { setError("Could not save. Try again."); } finally { setBusy(false); }
  }

  return (
    <section aria-labelledby="service-economics-h" className="mt-8">
      <h2 id="service-economics-h" className="text-lg font-semibold">Which services make money</h2>
      <p className="text-sm text-muted-foreground">Enter a service line&apos;s totals for a period{currency ? ` (${currency})` : ""}. Margin per service is calculated for you.</p>
      <div className="mt-3 grid gap-2 sm:grid-cols-3">
        <Input aria-label="Service line" placeholder="Service line (e.g. Installation)" value={serviceLine} onChange={(e) => setServiceLine(e.target.value)} />
        {FIELDS.map(([k, label]) => (
          <Input key={k} aria-label={label} placeholder={label} inputMode="decimal" value={values[k] ?? ""} onChange={(e) => { const val = e.target.value; setValues((v) => ({ ...v, [k]: val })); }} />
        ))}
      </div>
      <div className="mt-2 flex items-center gap-3">
        <Button onClick={save} disabled={busy || !serviceLine.trim() || !values.revenue?.trim()}>Save service economics</Button>
        {error ? <span role="alert" className="text-sm text-red-700">{error}</span> : null}
      </div>
      {rows.length > 0 ? (
        <table className="mt-4 w-full text-sm">
          <thead><tr className="text-left"><th>Service</th><th>Revenue</th><th>Direct cost</th><th>Margin</th><th>Margin %</th><th>Per labour hour</th><th>Per machine hour</th><th /></tr></thead>
          <tbody>
            {rows.map((r, i) => (
              <tr key={`${r.serviceLine}-${i}`}>
                <td>{r.serviceLine}</td><td>{r.revenue}</td><td>{r.directCost}</td><td>{r.contributionMargin}</td>
                <td>{Math.round(r.contributionMarginPct * 100)}%</td><td>{r.profitPerLabourHour ?? "—"}</td><td>{r.profitPerMachineHour ?? "—"}</td>
                <td>{r.lossMaking ? <Badge variant="destructive-accessible">Losing money</Badge> : null}</td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : null}
    </section>
  );
}
