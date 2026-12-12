"use client";

/**
 * Engagement experiments: propose, approve and start a bounded test, and read its status/result. Presentation only —
 * the server enforces membership, capability, plan quota, validation and the lifecycle transitions
 * (/api/engagements/[engagementId]/experiments*). Recording results/learning stays on the API until a result form is added.
 */
import { use, useCallback, useEffect, useState } from "react";
import { Badge, Button, Input, PageContainer, PageHeader } from "@/ui/primitives";
import { idempotentFetch } from "@/lib/client-idempotency";
import { HYPOTHESIS_TYPES, RISK_LEVELS, RIGOR_LEVELS } from "@/domain/experiment/experiment";

type Experiment = {
  id: string; name: string; status: string;
  plan: { hypothesis: { statement: string; successCriterion: string; successThreshold: number; failureThreshold: number; testDurationWeeks: number }; riskLevel: string; rigorLevel: string; requiredApprovals?: string[]; dependencies?: string[] };
  result?: { classification?: string } | null;
  learning?: { keyFinding?: string } | null;
};
const TEXT = [
  ["name", "Experiment name (5+ characters)"], ["statement", "Hypothesis: If we … then … (20+ characters)"], ["successCriterion", "Success criterion"],
  ["successMetric", "Primary metric"], ["secondaryMetric", "Secondary metric"], ["failureRisk", "What could go wrong (10+ characters)"],
  ["targetAudience", "Who is in the test"], ["controlGroup", "Control group"], ["confounder", "A factor that could confuse the result"],
  ["actionDescription", "What exactly will be done (20+ characters)"], ["estimatedEffort", "Effort (e.g. 6 hours)"],
  ["requiredApprovals", "Who must approve (comma-separated, e.g. finance, legal)"], ["dependencies", "What it is waiting on (comma-separated)"],
] as const;
const list = (v?: string) => (v ?? "").split(",").map((x) => x.trim()).filter(Boolean);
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
        hypothesis: { statement: f.statement, type: f.hypothesisType, successCriterion: f.successCriterion, successThreshold: n("successThreshold"), successMetric: f.successMetric, failureRisk: f.failureRisk, failureThreshold: n("failureThreshold"), testDurationWeeks: n("testDurationWeeks"), reviewCadenceWeeks: 1 },
        actionDescription: f.actionDescription, targetAudience: f.targetAudience, controlGroup: f.controlGroup, primaryMetric: f.successMetric,
        secondaryMetrics: [f.secondaryMetric], confoundingFactors: [f.confounder], estimatedCost: n("estimatedCost"), estimatedEffort: f.estimatedEffort,
        requiredCapabilities: [], dependencies: list(f.dependencies), requiredApprovals: list(f.requiredApprovals), riskLevel: f.riskLevel, rigorLevel: f.rigorLevel,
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
            {e.plan.requiredApprovals?.length ? <p className="text-xs">Approvals required: {e.plan.requiredApprovals.join(", ")}</p> : null}
            {e.plan.dependencies?.length ? <p className="text-xs">Waiting on: {e.plan.dependencies.join(", ")}</p> : null}
            {e.status === "active" || e.status === "completed" ? (
              <div className="mt-2 flex flex-wrap gap-2">
                <Input aria-label={`Percent complete ${e.id}`} placeholder="% complete (0-100)" inputMode="decimal" value={f[`pc-${e.id}`] ?? ""} onChange={(ev) => { const val = ev.target.value; setF((v) => ({ ...v, [`pc-${e.id}`]: val })); }} />
                <Button disabled={busy || !f[`pc-${e.id}`]} onClick={() => post("exp-progress", `${base}/${e.id}/progress`, { percentComplete: Number(f[`pc-${e.id}`]) })}>Record progress (100 = finished)</Button>
              </div>
            ) : null}
            {e.status === "completed" ? (
              <div className="mt-2 grid gap-2 sm:grid-cols-2">
                <select aria-label={`Outcome ${e.id}`} className="border rounded px-2" value={f[`cl-${e.id}`] ?? ""} onChange={(ev) => { const val = ev.target.value; setF((v) => ({ ...v, [`cl-${e.id}`]: val })); }}>
                  <option value="">Outcome…</option>{["success", "partial", "failure", "inconclusive"].map((o) => <option key={o} value={o}>{o}</option>)}
                </select>
                <select aria-label={`Trend ${e.id}`} className="border rounded px-2" value={f[`tr-${e.id}`] ?? ""} onChange={(ev) => { const val = ev.target.value; setF((v) => ({ ...v, [`tr-${e.id}`]: val })); }}>
                  <option value="">Trend…</option>{["increasing", "decreasing", "flat"].map((o) => <option key={o} value={o}>{o}</option>)}
                </select>
                <Input aria-label={`Measured value ${e.id}`} placeholder="Measured value" inputMode="decimal" value={f[`mv-${e.id}`] ?? ""} onChange={(ev) => { const val = ev.target.value; setF((v) => ({ ...v, [`mv-${e.id}`]: val })); }} />
                <Input aria-label={`Change ${e.id}`} placeholder="Change vs baseline" inputMode="decimal" value={f[`ch-${e.id}`] ?? ""} onChange={(ev) => { const val = ev.target.value; setF((v) => ({ ...v, [`ch-${e.id}`]: val })); }} />
                <Input aria-label={`Actual cost ${e.id}`} placeholder="Actual cost" inputMode="decimal" value={f[`ac-${e.id}`] ?? ""} onChange={(ev) => { const val = ev.target.value; setF((v) => ({ ...v, [`ac-${e.id}`]: val })); }} />
                <Input aria-label={`ROI ${e.id}`} placeholder="ROI" inputMode="decimal" value={f[`roi-${e.id}`] ?? ""} onChange={(ev) => { const val = ev.target.value; setF((v) => ({ ...v, [`roi-${e.id}`]: val })); }} />
                <select aria-label={`Data quality ${e.id}`} className="border rounded px-2" value={f[`dq-${e.id}`] ?? ""} onChange={(ev) => { const val = ev.target.value; setF((v) => ({ ...v, [`dq-${e.id}`]: val })); }}>
                  <option value="">Data quality…</option>{["high", "medium", "low"].map((o) => <option key={o} value={o}>{o}</option>)}
                </select>
                <Button disabled={busy || ["cl", "tr", "mv", "ch", "ac", "roi", "dq"].some((k) => !f[`${k}-${e.id}`])} onClick={() => post("exp-result", `${base}/${e.id}/result`, {
                  classification: f[`cl-${e.id}`], successThresholdMet: f[`cl-${e.id}`] === "success", primaryMetricValue: Number(f[`mv-${e.id}`]), primaryMetricChange: Number(f[`ch-${e.id}`]),
                  primaryMetricTrend: f[`tr-${e.id}`], secondaryResults: {}, actualCost: Number(f[`ac-${e.id}`]), roi: Number(f[`roi-${e.id}`]), dataQuality: f[`dq-${e.id}`],
                })}>Record result</Button>
              </div>
            ) : null}
            {e.status === "analyzed" ? (
              <div className="mt-2 grid gap-2">
                <Input aria-label={`Key finding ${e.id}`} placeholder="What did we learn? (10+ characters)" value={f[`kf-${e.id}`] ?? ""} onChange={(ev) => { const val = ev.target.value; setF((v) => ({ ...v, [`kf-${e.id}`]: val })); }} />
                <Input aria-label={`Implications ${e.id}`} placeholder="What does it change? (10+ characters)" value={f[`im-${e.id}`] ?? ""} onChange={(ev) => { const val = ev.target.value; setF((v) => ({ ...v, [`im-${e.id}`]: val })); }} />
                <select aria-label={`Confidence ${e.id}`} className="border rounded px-2" value={f[`cf-${e.id}`] ?? ""} onChange={(ev) => { const val = ev.target.value; setF((v) => ({ ...v, [`cf-${e.id}`]: val })); }}>
                  <option value="">Confidence in this learning…</option>{["low", "medium", "high"].map((o) => <option key={o} value={o}>{o}</option>)}
                </select>
                <Button disabled={busy || !f[`kf-${e.id}`] || !f[`im-${e.id}`] || !f[`cf-${e.id}`]} onClick={() => post("exp-learning", `${base}/${e.id}/learning`, { keyFinding: f[`kf-${e.id}`], implications: f[`im-${e.id}`], confidence: f[`cf-${e.id}`] })}>Save learning</Button>
              </div>
            ) : null}
            {e.learning?.keyFinding ? <p className="text-sm">Learning: {e.learning.keyFinding}</p> : null}
          </li>
        ))}
        {items.length === 0 ? <li className="text-sm text-muted-foreground">No experiments yet.</li> : null}
      </ul>
      <h2 className="mt-6 text-lg font-semibold">Propose an experiment</h2>
      <div className="mt-2 grid gap-2 sm:grid-cols-2">
        {TEXT.map(([k, label]) => <Input key={k} aria-label={label} placeholder={label} value={f[k] ?? ""} onChange={(e) => { const val = e.target.value; setF((v) => ({ ...v, [k]: val })); }} />)}
        <select aria-label="Hypothesis type" className="border rounded px-2" value={f.hypothesisType ?? ""} onChange={(e) => { const val = e.target.value; setF((v) => ({ ...v, hypothesisType: val })); }}>
          <option value="">Hypothesis type…</option>{HYPOTHESIS_TYPES.map((t) => <option key={t} value={t}>{t.replace(/_/g, " ")}</option>)}
        </select>
        <select aria-label="Risk level" className="border rounded px-2" value={f.riskLevel} onChange={(e) => { const val = e.target.value; setF((v) => ({ ...v, riskLevel: val })); }}>
          {RISK_LEVELS.map((t) => <option key={t} value={t}>risk: {t}</option>)}
        </select>
        <select aria-label="Rigor level" className="border rounded px-2" value={f.rigorLevel} onChange={(e) => { const val = e.target.value; setF((v) => ({ ...v, rigorLevel: val })); }}>
          {RIGOR_LEVELS.map((t) => <option key={t} value={t}>rigor: {t}</option>)}
        </select>
        {NUM.map(([k, label]) => <Input key={k} aria-label={label} placeholder={label} inputMode="decimal" value={f[k] ?? ""} onChange={(e) => { const val = e.target.value; setF((v) => ({ ...v, [k]: val })); }} />)}
      </div>
      <Button className="mt-3" disabled={busy || !f.hypothesisType} onClick={propose}>Save as draft</Button>
    </PageContainer>
  );
}
