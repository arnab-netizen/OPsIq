"use client";

/**
 * Engagement experiments: propose, approve and start a bounded test, and read its status/result. Presentation only —
 * the server enforces membership, capability, plan quota, validation and the lifecycle transitions
 * (/api/engagements/[engagementId]/experiments*). Recording results/learning stays on the API until a result form is added.
 */
import { use, useCallback, useEffect, useState } from "react";
import { Badge, Button, Input, PageContainer, PageHeader } from "@/ui/primitives";
import { idempotentFetch } from "@/lib/client-idempotency";

type Experiment = {
  id: string; name: string; status: string;
  plan: { hypothesis: { statement: string; successCriterion: string; successThreshold: number; failureThreshold: number; testDurationWeeks: number }; riskLevel: string; rigorLevel: string };
  result?: { classification?: string } | null;
};
const TEXT = [
  ["name", "Experiment name (5+ characters)"], ["statement", "Hypothesis: If we … then … (20+ characters)"], ["successCriterion", "Success criterion"],
  ["successMetric", "Primary metric"], ["secondaryMetric", "Secondary metric"], ["failureRisk", "What could go wrong (10+ characters)"],
  ["targetAudience", "Who is in the test"], ["controlGroup", "Control group"], ["confounder", "A factor that could confuse the result"],
  ["actionDescription", "What exactly will be done (20+ characters)"], ["estimatedEffort", "Effort (e.g. 6 hours)"],
] as const;
const NUM = [["successThreshold", "Success threshold (>0)"], ["failureThreshold", "Stop if result is worse than (negative)"], ["testDurationWeeks", "Weeks to run"], ["estimatedCost", "Estimated cost"]] as const;

export default function ExperimentsPage({ params }: { params: Promise<{ engagementId: string }> }) {
  const { engagementId } = use(params);
  const base = `/api/engagements/${engagementId}/experiments`;
  const [items, setItems] = useState<Experiment[]>([]);
  const [f, setF] = useState<Record<string, string>>({ riskLevel: "low", rigorLevel: "standard" });
  const [msg, setMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    const res = await fetch(base).catch(() => null);
    if (res?.ok) setItems(((await res.json()) as { experiments?: Experiment[] }).experiments ?? []);
    else if (res) setMsg("You do not have access to this engagement's experiments.");
  }, [base]);
  // eslint-disable-next-line react-hooks/set-state-in-effect -- fetch-on-mount
  useEffect(() => { void load(); }, [load]);

  async function post(prefix: string, url: string, body?: unknown) {
    setBusy(true); setMsg(null);
    try {
      const res = await idempotentFetch(prefix, url, { method: "POST", headers: { "Content-Type": "application/json" }, ...(body ? { body: JSON.stringify(body) } : {}) });
      if (!res.ok) setMsg("The request was refused. Check every field, your plan allowance and your access.");
      else { await load(); return true; }
    } catch { setMsg("Could not complete the request. Try again."); } finally { setBusy(false); }
    return false;
  }

  async function propose() {
    const n = (k: string) => Number(f[k]);
    const ok = await post("exp-create", base, {
      engagementId, name: f.name,
      plan: {
        hypothesis: { statement: f.statement, type: "operational_efficiency", successCriterion: f.successCriterion, successThreshold: n("successThreshold"), successMetric: f.successMetric, failureRisk: f.failureRisk, failureThreshold: n("failureThreshold"), testDurationWeeks: n("testDurationWeeks"), reviewCadenceWeeks: 1 },
        actionDescription: f.actionDescription, targetAudience: f.targetAudience, controlGroup: f.controlGroup, primaryMetric: f.successMetric,
        secondaryMetrics: [f.secondaryMetric], confoundingFactors: [f.confounder], estimatedCost: n("estimatedCost"), estimatedEffort: f.estimatedEffort,
        requiredCapabilities: [], dependencies: [], requiredApprovals: [], riskLevel: f.riskLevel, rigorLevel: f.rigorLevel,
      },
    });
    if (ok) setF({ riskLevel: "low", rigorLevel: "standard" });
  }

  return (
    <PageContainer>
      <PageHeader title="Experiments" description="Test an idea small before committing. Each experiment has a success line and a stop line." />
      {msg ? <p role="alert" className="text-sm text-red-700">{msg}</p> : null}
      <ul className="mt-4 space-y-3">
        {items.map((e) => (
          <li key={e.id} className="rounded border p-3">
            <div className="flex items-center gap-2"><strong>{e.name}</strong><Badge variant="muted-accessible">{e.status}</Badge>{e.result?.classification ? <Badge variant="default-accessible">{e.result.classification}</Badge> : null}</div>
            <p className="text-sm">{e.plan.hypothesis.statement}</p>
            <p className="text-xs text-muted-foreground">Success: {e.plan.hypothesis.successCriterion} (≥ {e.plan.hypothesis.successThreshold}) · Stop at {e.plan.hypothesis.failureThreshold} · {e.plan.hypothesis.testDurationWeeks} weeks · risk {e.plan.riskLevel}</p>
            {e.status === "draft" ? <Button disabled={busy} onClick={() => post("exp-approve", `${base}/${e.id}/approve`)}>Approve</Button> : null}
            {e.status === "approved" ? <Button disabled={busy} onClick={() => post("exp-start", `${base}/${e.id}/start`)}>Start</Button> : null}
          </li>
        ))}
        {items.length === 0 ? <li className="text-sm text-muted-foreground">No experiments yet.</li> : null}
      </ul>
      <h2 className="mt-6 text-lg font-semibold">Propose an experiment</h2>
      <div className="mt-2 grid gap-2 sm:grid-cols-2">
        {TEXT.map(([k, label]) => <Input key={k} aria-label={label} placeholder={label} value={f[k] ?? ""} onChange={(e) => setF((v) => ({ ...v, [k]: e.target.value }))} />)}
        {NUM.map(([k, label]) => <Input key={k} aria-label={label} placeholder={label} inputMode="decimal" value={f[k] ?? ""} onChange={(e) => setF((v) => ({ ...v, [k]: e.target.value }))} />)}
      </div>
      <Button className="mt-3" disabled={busy} onClick={propose}>Save as draft</Button>
    </PageContainer>
  );
}
