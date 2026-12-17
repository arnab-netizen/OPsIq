"use client";

/** What is switched on and what OpsIQ is doing about it. Presentation only: every figure comes from /api/owner/automation/context. */
import { useEffect, useState } from "react";

type Ctx = {
  standingPolicies: { active: number; expired: number; revoked: number; superseded: number };
  delegation: { open: number; stalled: number; failed: number; completed: number };
  reassessment: { open: number };
  ownerDecisionsRaised: number;
  workload: { handledByOpsIQ: number; decisionsRequested: number; decisionsCompleted: number; delegated: number; delegatedCompleted: number };
};

export function AutomationContextCard() {
  const [c, setC] = useState<Ctx | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let live = true;
    fetch("/api/owner/automation/context").then(async (r) => { if (!live) return; if (r.ok) setC((await r.json()) as Ctx); else setFailed(true); }).catch(() => live && setFailed(true));
    return () => { live = false; };
  }, []);
  if (failed) return <p role="alert" className="text-sm text-red-700">The activation context could not be loaded.</p>;
  if (!c) return null;
  return (
    <section aria-labelledby="activation-h" className="mb-6 rounded-lg border p-4 text-sm">
      <h2 id="activation-h" className="font-bold mb-2">What is switched on</h2>
      <ul className="space-y-1">
        <li><strong>Standing policies:</strong> {c.standingPolicies.active} active · {c.standingPolicies.expired} expired · {c.standingPolicies.revoked} revoked · {c.standingPolicies.superseded} superseded</li>
        <li><strong>Delegated work:</strong> {c.delegation.open} open · {c.delegation.stalled} stalled · {c.delegation.failed} failed · {c.delegation.completed} completed</li>
        <li><strong>Reassessments open:</strong> {c.reassessment.open} · <strong>Waiting on you:</strong> {c.ownerDecisionsRaised}</li>
        <li><strong>This week:</strong> OpsIQ handled {c.workload.handledByOpsIQ} · you were asked {c.workload.decisionsRequested}, decided {c.workload.decisionsCompleted} · delegated {c.workload.delegated}, completed {c.workload.delegatedCompleted}</li>
      </ul>
    </section>
  );
}
