"use client";

/** Measured owner workload (counts only). Presentation of GET /api/owner/workload; nothing is estimated here. */
import { useEffect, useState } from "react";

type Win = { ownerDecisions: number; handledByOpsIQ: number; delegated: number; delegatedCompleted: number };
type Measure = { windowDays: number; current: Win; previous: Win; ownerDecisionsChange: number | null };

export function OwnerWorkloadCard() {
  const [m, setM] = useState<Measure | null>(null);
  useEffect(() => {
    let alive = true;
    fetch("/api/owner/workload").then((r) => (r.ok ? r.json() : null)).then((j) => { if (alive) setM(j as Measure | null); }).catch(() => undefined);
    return () => { alive = false; };
  }, []);
  if (!m) return null;
  const c = m.current;
  const change = m.ownerDecisionsChange;
  return (
    <section className="border rounded-lg p-4 bg-card" data-testid="owner-workload">
      <div className="text-xs uppercase text-muted-foreground">Your workload, last {m.windowDays} days (counted)</div>
      <p className="mt-1 text-sm">
        You decided <strong>{c.ownerDecisions}</strong>; OpsIQ handled <strong>{c.handledByOpsIQ}</strong>; <strong>{c.delegated}</strong> delegated ({c.delegatedCompleted} completed).
      </p>
      <p className="text-xs text-muted-foreground">
        {change === null ? "Not enough recorded history to compare with the week before." : change < 0 ? `${-change} fewer decisions than the week before.` : change > 0 ? `${change} more decisions than the week before.` : "Same number of decisions as the week before."}
      </p>
    </section>
  );
}
