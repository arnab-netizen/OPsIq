"use client";

/** Measured owner workload (counts only). Presentation of GET /api/owner/workload; nothing is estimated here. */
import { useEffect, useState } from "react";

type Win = { decisionsRequested: number; decisionsCompleted: number; handledByOpsIQ: number; activityVolume: number; delegated: number; delegatedCompleted: number };
type Measure = { windowDays: number; current: Win; previous: Win; decisionsRequestedChange: number | null; ownerShareChange: number | null };

export function OwnerWorkloadCard() {
  const [m, setM] = useState<Measure | null>(null);
  useEffect(() => {
    let alive = true;
    fetch("/api/owner/workload").then((r) => (r.ok ? r.json() : null)).then((j) => { if (alive) setM(j as Measure | null); }).catch(() => undefined);
    return () => { alive = false; };
  }, []);
  if (!m) return null;
  const c = m.current;
  const share = m.ownerShareChange;
  return (
    <section className="border rounded-lg p-4 bg-card" data-testid="owner-workload">
      <div className="text-xs uppercase text-muted-foreground">Your workload, last {m.windowDays} days (counted)</div>
      <p className="mt-1 text-sm">
        <strong>{c.decisionsRequested}</strong> items needed your decision and you decided <strong>{c.decisionsCompleted}</strong>; OpsIQ handled <strong>{c.handledByOpsIQ}</strong> without you; <strong>{c.delegated}</strong> delegated ({c.delegatedCompleted} completed).
      </p>
      <p className="text-xs text-muted-foreground">
        {share === null
          ? "Not enough recorded history to compare with the week before."
          : share < 0 ? "A smaller share of this week's activity needed you than the week before."
            : share > 0 ? "A larger share of this week's activity needed you than the week before." : "The same share of activity needed you as the week before."}
        {" "}Activity this week: {c.activityVolume} events (last week: {m.previous.activityVolume}).
      </p>
    </section>
  );
}
