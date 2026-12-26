"use client";

import { ActionExposureControl } from "@/components/owner/finance/ActionExposureControl";
import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { BudgetCashForecast } from "@/components/owner/BudgetCashForecast";
import { Badge, Button, Input, Select, CardDashboardSkeleton, PageHeader, PageContainer } from "@/ui/primitives";
import { assessWorkingCapitalAgeing } from "@/domain/owner-budget/working-capital-ageing";
import { BusinessContextSelector } from "@/components/owner/BusinessContextSelector";
import { useActiveBusiness } from "@/context/active-business-context";

import { withBusinessScopeReset } from "@/lib/business-scope/with-business-scope-reset";
/* eslint-disable @typescript-eslint/no-explicit-any, react-hooks/set-state-in-effect -- dynamic budget plan payloads are untyped; load() fetch-on-mount is intentional */

/**
 * Owner UI — Budget & Profit Plan.
 *
 * Presents the existing Dynamic Budget backend (mode classifier, capital allocation,
 * reassessment, forecast, spend governance, authority, override) to the owner. It
 * READS the existing routes only — it does not re-implement or duplicate any
 * backend logic. It never presents unverified data as verified, never hides
 * confidence, and labels advisory generated actions as NOT persisted execution tasks.
 *
 * Module honesty: DYNAMIC_BUDGET_MODULE_INTEGRATED_PARTIAL (not OWNER_MODE_READY).
 */

const MODE_VARIANT: Record<string, "default-accessible" | "success-accessible" | "warning-accessible" | "destructive-accessible" | "muted-accessible"> = {
  EMERGENCY: "destructive-accessible",
  STABILIZE: "warning-accessible",
  HYBRID: "warning-accessible",
  PROFIT_INCREASE: "default-accessible",
  GROW: "success-accessible",
  SCALE: "success-accessible",
  DATA_INSUFFICIENT: "muted-accessible",
};

const CONFIDENCE_VARIANT: Record<string, "default-accessible" | "success-accessible" | "warning-accessible" | "destructive-accessible" | "muted-accessible"> = {
  UNVERIFIED: "destructive-accessible",
  PARTIAL: "warning-accessible",
  OPERATIONAL: "default-accessible",
  VERIFIED: "success-accessible",
  AUDITED: "success-accessible",
};

const SIGNAL_VARIANT: Record<string, "default-accessible" | "success-accessible" | "warning-accessible" | "destructive-accessible" | "muted-accessible"> = {
  INFO: "muted-accessible",
  LOW: "muted-accessible",
  MEDIUM: "warning-accessible",
  HIGH: "destructive-accessible",
  CRITICAL: "destructive-accessible",
};

// Owner-relevant limits of this page, in plain language. Build/test status is developer
// information and does not belong on an owner surface.
const ABOUT_THESE_FIGURES =
  "This plan uses the information entered in OpsIQ. Live POS, payment-gateway and bank feeds are not connected automatically, so revenue-assurance, working-capital ageing and vendor benchmarks reflect only what has been entered.";
const TASK_STATUS_VARIANT: Record<string, "default-accessible" | "success-accessible" | "warning-accessible" | "destructive-accessible" | "muted-accessible"> = {
  proposed: "muted-accessible",
  assigned: "default-accessible",
  in_progress: "warning-accessible",
  blocked: "destructive-accessible",
  completed: "success-accessible",
  cancelled: "muted-accessible",
};

// Verified against BudgetMode in src/domain/owner-budget/types.ts.
const MODE_LABEL: Record<string, string> = {
  EMERGENCY: "Emergency",
  STABILIZE: "Stabilize",
  HYBRID: "Hybrid",
  PROFIT_INCREASE: "Profit increase",
  GROW: "Grow",
  SCALE: "Scale",
  DATA_INSUFFICIENT: "Data insufficient",
};
// Verified against BudgetConfidenceLevel in src/domain/owner-budget/types.ts. Also reused for
// the working-capital-ageing AgeingConfidence (working-capital-ageing.ts), which shares
// UNVERIFIED/PARTIAL and adds INSUFFICIENT.
const CONFIDENCE_LABEL: Record<string, string> = {
  UNVERIFIED: "Unverified",
  PARTIAL: "Partial",
  OPERATIONAL: "Operational",
  VERIFIED: "Verified",
  AUDITED: "Audited",
  INSUFFICIENT: "Insufficient",
};
// Verified against PlanDecisionType in src/domain/owner-budget/types.ts (used by
// plan.decisionType / generated-action.decisionType -- distinct from SpendDecisionType).
const DECISION_TYPE_LABEL: Record<string, string> = {
  APPROVE: "Approve",
  BLOCK: "Block",
  PAUSE: "Pause",
  REDUCE: "Reduce",
  INCREASE: "Increase",
  REALLOCATE: "Reallocate",
  INVESTIGATE: "Investigate",
  DEFER: "Defer",
  ESCALATE: "Escalate",
  COLLECT_EVIDENCE: "Collect evidence",
};
// Verified against BudgetAuthorityStatus in src/domain/owner-budget/budget-authority.ts.
const AUTHORITY_STATUS_LABEL: Record<string, string> = {
  NORMAL: "Normal",
  WATCH: "Watch",
  RESTRICTED: "Restricted",
  OWNER_APPROVAL_REQUIRED: "Owner approval required",
  SUSPENDED_FOR_CATEGORY: "Suspended for category",
  RESTORED: "Restored",
};

// BudgetSignalType (src/domain/owner-budget/types.ts) is a 30+-value, mechanically-regular
// lowercase_snake_case enum of plain English words -- a generic converter, not a hand-written
// per-value map, matching this file's own "no invented meaning, just format" scope.
function humanizeSignalType(value: string): string {
  if (!value) return value;
  return value.charAt(0).toUpperCase() + value.slice(1).replace(/_/g, " ");
}

async function api(path: string, init?: RequestInit) {
  const res = await fetch(path, {
    ...init,
    headers: { "Content-Type": "application/json", ...(init?.headers || {}) },
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data?.error?.message || data?.error || `Request failed (${res.status})`);
  return data;
}

function OwnerBudgetPlanPageBody() {
  const { businesses, activeBusinessId, needsBusinessRecovery, setActiveBusinessId, loading: contextLoading } = useActiveBusiness();
  const [guidance, setGuidance] = useState<any | null>(null);
  const [plan, setPlan] = useState<any | null>(null);
  const [forecast, setForecast] = useState<any | null>(null);
  const [authorities, setAuthorities] = useState<any[]>([]);
  const [tasks, setTasks] = useState<any[]>([]);
  const [wcItems, setWcItems] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [verifying, setVerifying] = useState<string | null>(null);
  const [verifyValue, setVerifyValue] = useState("");
  const [busy, setBusy] = useState(false);
  const [showOverride, setShowOverride] = useState(false);
  const [showWcForm, setShowWcForm] = useState(false);
  const requestSeq = useRef(0);

  const load = useCallback(async (businessId: string) => {
    const seq = ++requestSeq.current;
    setLoading(true);
    setError(null);
    try {
      const qs = `?businessId=${businessId}`;
      const [g, snaps, fc, auth, tk, wc] = await Promise.all([
        api(`/api/owner/budget/guidance${qs}`).catch(() => null),
        api(`/api/owner/budget/snapshots${qs}`).catch(() => []),
        api(`/api/owner/budget/forecast${qs}`).catch(() => null),
        api(`/api/owner/budget/authority${qs}`).catch(() => []),
        api(`/api/owner/budget/actions${qs}`).catch(() => []),
        api(`/api/owner/budget/working-capital${qs}`).catch(() => []),
      ]);
      if (requestSeq.current !== seq) return;
      setGuidance(g);
      const current = Array.isArray(snaps) ? (snaps.find((s: any) => s.isCurrent) ?? snaps[0] ?? null) : null;
      setPlan(current?.plan ?? null);
      setForecast(fc);
      setAuthorities(Array.isArray(auth) ? auth : []);
      setTasks(Array.isArray(tk) ? tk : []);
      setWcItems(Array.isArray(wc) ? wc : []);
    } catch (e) {
      if (requestSeq.current !== seq) return;
      setError(e instanceof Error ? e.message : "Failed to load budget plan");
    } finally {
      if (requestSeq.current === seq) setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (contextLoading) return;
    if (needsBusinessRecovery) return;
    if (!activeBusinessId) {
      setGuidance(null); setPlan(null); setForecast(null); setAuthorities([]); setTasks([]); setWcItems([]);
      setLoading(false);
      return;
    }
    void load(activeBusinessId);
  }, [contextLoading, activeBusinessId, needsBusinessRecovery, load]);

  const onSwitchBusiness = useCallback((id: string) => {
    setLoading(true);
    setActiveBusinessId(id);
  }, [setActiveBusinessId]);

  async function submitOverride(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!activeBusinessId || !plan) return;
    setBusy(true);
    setError(null);
    const fd = new FormData(e.currentTarget);
    try {
      await api("/api/owner/budget/override", {
        method: "POST",
        body: JSON.stringify({
          businessId: activeBusinessId,
          originalRecommendation: plan.nextBestAction,
          riskWarning: `Overriding the ${plan.mode} plan's recommendation ("${plan.decisionType}") may accept the risk it was protecting against.`,
          reason: fd.get("reason"),
          affectedLines: Array.isArray(plan.affectedBudgetLines) ? plan.affectedBudgetLines : [],
          expectedConsequence: fd.get("expectedConsequence"),
          reviewInDays: parseInt(String(fd.get("reviewInDays") || "14"), 10),
        }),
      });
      setShowOverride(false);
      await load(activeBusinessId);
    } catch (e) {
      // The server refuses illegal/unsafe overrides (vendor-bank-unverified, statutory
      // reserve, unlawful action) — surface that refusal honestly.
      setError(e instanceof Error ? e.message : "Override rejected");
    } finally {
      setBusy(false);
    }
  }

  async function updateTask(actionId: string, status: string) {
    if (!activeBusinessId) return;
    setBusy(true);
    setError(null);
    try {
      const body: Record<string, unknown> = { status };
      if (status === "completed") {
        const notes = window.prompt("Completion notes (required to close an execution task):");
        if (!notes) { setBusy(false); return; }
        const evidence = window.prompt("Completion evidence (required) — comma-separated references:");
        if (!evidence) { setBusy(false); return; }
        body.completionNotes = notes;
        body.completionEvidence = evidence.split(",").map((s) => s.trim()).filter(Boolean);
      }
      await api(`/api/owner/budget/actions/${actionId}`, { method: "PATCH", body: JSON.stringify(body) });
      await load(activeBusinessId);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to update execution task");
    } finally {
      setBusy(false);
    }
  }

  async function verifyTaskOutcome(actionId: string) {
    const actualImpact = Number(verifyValue);
    if (verifyValue.trim() === "" || !Number.isFinite(actualImpact)) { setError("Enter the measured impact as a number."); return; }
    setBusy(true); setError(null);
    try {
      await api(`/api/owner/budget/actions/${actionId}/verify-outcome`, { method: "POST", body: JSON.stringify({ actualImpact }) });
      setVerifying(null); setVerifyValue("");
      if (activeBusinessId) await load(activeBusinessId);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to verify outcome");
    } finally {
      setBusy(false);
    }
  }

  async function submitWcItem(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!activeBusinessId) return;
    setBusy(true);
    setError(null);
    const fd = new FormData(e.currentTarget);
    try {
      const dueRaw = String(fd.get("dueDate") || "");
      await api("/api/owner/budget/working-capital", {
        method: "POST",
        body: JSON.stringify({
          businessId: activeBusinessId,
          kind: fd.get("kind"),
          counterparty: fd.get("counterparty"),
          amount: Number(fd.get("amount")),
          dueDate: dueRaw ? new Date(dueRaw).toISOString() : null,
          status: "open",
          sourceType: "MANUAL",
        }),
      });
      setShowWcForm(false);
      await load(activeBusinessId);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to record working-capital item");
    } finally {
      setBusy(false);
    }
  }

  if (contextLoading || loading) return <CardDashboardSkeleton label="Loading Budget & Profit Plan" />;
  if (needsBusinessRecovery) return (
    <PageContainer>
      <p>Your previously selected business is no longer available. Choose a business to continue.</p>
      <BusinessContextSelector businesses={businesses} selectedId={null} onChange={onSwitchBusiness} />
    </PageContainer>
  );

  const list: any[] = businesses ?? [];
  const mode = guidance?.mode ?? plan?.mode ?? null;
  const confidence = guidance?.confidence ?? plan?.confidence ?? null;
  const decisionType = plan?.decisionType ?? guidance?.decisionType ?? null;
  const signals: any[] = plan?.signals ?? guidance?.signals ?? [];
  const actions: any[] = plan?.generatedActions ?? guidance?.generatedActions ?? [];
  // Owner-entered (manual / import-ready) working-capital ageing — computed client-side
  // from the entered items via the SAME pure ageing engine the backend uses. This is
  // owner-entered data, distinct from the governed budget recommendation above.
  const wcAgeing: any = wcItems.length > 0
    ? assessWorkingCapitalAgeing({
        asOf: new Date(),
        items: wcItems.map((i: any) => ({ kind: i.kind, amount: i.amount, dueDate: i.dueDate, counterparty: i.counterparty, status: i.status, sourceType: i.sourceType, updatedAt: i.updatedAt })),
      })
    : null;
  const wcBuckets = (b: any) => b
    ? [["not due", b.current], ["0–30", b.d0_30], ["31–60", b.d31_60], ["61–90", b.d61_90], ["90+", b.d90_plus]]
    : [];

  return (
    <PageContainer>
      <div className="mb-2">
        <PageHeader
          title="Budget & Profit Plan"
          description="Governed budget mode, capital allocation, cash/profit forecast, spend control, and the next budget action — evidence-gated, not guesses. Your overall main target is on Home."
          actions={<Link href="/owner"><Button>← Command Center</Button></Link>}
        />
      </div>

      <div className="mb-6 rounded-md border border-border bg-muted/30 p-3 text-xs space-y-1" data-testid="budget-about-figures">
        <div className="font-semibold">About these figures</div>
        <div>{ABOUT_THESE_FIGURES}</div>
      </div>

      {error && (
        <div className="mb-4 rounded-md border border-destructive/20 bg-destructive/5 p-3 text-sm text-[var(--destructive-text)]">{error}</div>
      )}

      {list.length === 0 ? (
        <div className="border rounded-lg p-8 text-center text-muted-foreground">
          No businesses yet. Start in <Link href="/owner/finance" className="underline">Finance</Link> to create one and record financials.
        </div>
      ) : (
        <>
          <div className="mb-6">
            <BusinessContextSelector
              businesses={list}
              selectedId={activeBusinessId}
              onChange={onSwitchBusiness}
            />
          </div>

          {!guidance?.hasPlan && !plan ? (
            <div className="border rounded-lg p-8 text-center text-muted-foreground">
              No budget plan yet for this business. Create a budget period, add spend, or record financials so a plan can be reassessed.
            </div>
          ) : (
            <div className="space-y-6">
              {/* 1 + 2: Mode + confidence */}
              <section className="border rounded-lg p-4 bg-card flex flex-wrap items-center justify-between gap-3">
                <div>
                  <div className="text-xs uppercase text-muted-foreground">Current budget mode</div>
                  <div className="flex flex-wrap items-center gap-2 mt-1">
                    <Badge variant={MODE_VARIANT[mode] ?? "muted-accessible"}>{mode ? (MODE_LABEL[mode] ?? mode) : "—"}</Badge>
                    <Badge variant={CONFIDENCE_VARIANT[confidence] ?? "muted-accessible"}>confidence: {confidence ? (CONFIDENCE_LABEL[confidence] ?? confidence) : "—"}</Badge>
                    {plan?.highRiskBlocked && <Badge variant="destructive-accessible">high-risk recommendations blocked</Badge>}
                  </div>
                </div>
                <div className="text-right text-xs text-muted-foreground">
                  {guidance?.version != null && <div>plan v{guidance.version}</div>}
                  {guidance?.reassessedAt && <div>reassessed {new Date(guidance.reassessedAt).toLocaleString()}</div>}
                </div>
              </section>

              {confidence && confidence !== "VERIFIED" && confidence !== "AUDITED" && (
                <div className="rounded-md border border-warning/30 bg-warning/5 p-3 text-sm">
                  ⚠ Data confidence is <strong>{CONFIDENCE_LABEL[confidence] ?? confidence}</strong>. Irreversible spend (hiring, capex, new branch, major marketing) is blocked below VERIFIED — figures may be ranges, not precise amounts.
                </div>
              )}

              {/* 3: What changed */}
              {plan?.whatChanged && (
                <section className="border rounded-lg p-4 bg-card">
                  <div className="text-xs uppercase text-muted-foreground">What changed</div>
                  <div className="text-sm">
                    <strong>{plan.whatChanged.field}</strong>
                    {plan.whatChanged.previousValue != null && <> — from <code>{String(plan.whatChanged.previousValue)}</code></>}
                    {plan.whatChanged.newValue != null && <> to <code>{String(plan.whatChanged.newValue)}</code></>}
                  </div>
                  {Array.isArray(plan.affectedBudgetLines) && plan.affectedBudgetLines.length > 0 && (
                    <div className="text-xs text-muted-foreground mt-1">Affected lines: {plan.affectedBudgetLines.join(", ")}</div>
                  )}
                </section>
              )}

              {/* 4: Next best action */}
              <section className="border-2 border-foreground/10 rounded-lg p-4 bg-card">
                <div className="text-xs uppercase text-muted-foreground">Next budget action (this area only)</div>
                <div className="flex items-center gap-2 mt-1">
                  <Badge variant="default-accessible">{decisionType ? (DECISION_TYPE_LABEL[decisionType] ?? decisionType) : "—"}</Badge>
                  <span className="font-semibold">{plan?.nextBestAction ?? guidance?.nextBestAction}</span>
                </div>
                <p className="text-xs text-muted-foreground mt-1">Why first: {plan?.topConstraint ?? guidance?.topRisk}</p>
                <div className="mt-2 grid grid-cols-1 sm:grid-cols-3 gap-2 text-xs text-muted-foreground">
                  <div><strong>Cash:</strong> {plan?.cashImpact ?? "—"}</div>
                  <div><strong>Profit:</strong> {plan?.profitImpact ?? "—"}</div>
                  <div><strong>Runway:</strong> {plan?.runwayImpact ?? "—"}</div>
                </div>
              </section>

              {/* 5: Forecast */}
              <BudgetCashForecast forecast={forecast} />

              {/* 6: Fund allocation */}
              {Array.isArray(plan?.fundAllocationChanges) && plan.fundAllocationChanges.length > 0 && (
                <section className="border rounded-lg p-4 bg-card">
                  <h2 className="font-bold mb-2">Fund allocation</h2>
                  <ul className="space-y-1 text-sm">
                    {plan.fundAllocationChanges.map((c: string, i: number) => (<li key={i} className="text-muted-foreground">• {c}</li>))}
                  </ul>
                </section>
              )}

              {/* 7: Spend governance */}
              <section className="border rounded-lg p-4 bg-card">
                <h2 className="font-bold mb-2">Spend governance</h2>
                {Array.isArray(plan?.spendRestrictions) && plan.spendRestrictions.length > 0 ? (
                  <ul className="space-y-1 text-sm">
                    {plan.spendRestrictions.map((r: string, i: number) => (<li key={i} className="text-muted-foreground">• {r}</li>))}
                  </ul>
                ) : <p className="text-sm text-muted-foreground">No active spend restrictions.</p>}
                {Array.isArray(plan?.requiredProof) && plan.requiredProof.length > 0 && (
                  <p className="text-xs text-muted-foreground mt-2"><strong>Proof required:</strong> {plan.requiredProof.join("; ")}</p>
                )}
                {signals.length > 0 && (
                  <div className="mt-2 flex flex-wrap gap-2">
                    {signals.map((s: any, i: number) => (
                      <span key={i} title={s.message}>
                        <Badge variant={SIGNAL_VARIANT[s.severity] ?? "muted-accessible"}>{humanizeSignalType(s.type)}</Badge>
                      </span>
                    ))}
                  </div>
                )}
              </section>

              {/* 8: Accountability */}
              <section className="border rounded-lg p-4 bg-card">
                <h2 className="font-bold mb-2">Accountability</h2>
                {Array.isArray(plan?.accountableRoles) && plan.accountableRoles.length > 0 && (
                  <div className="text-sm text-muted-foreground">Accountable: {plan.accountableRoles.join(", ")}</div>
                )}
                {authorities.length > 0 ? (
                  <div className="mt-2 space-y-1 text-xs">
                    {authorities.map((a: any) => (
                      <div key={a.id} className="flex justify-between border-b py-1">
                        <span>{a.subjectRole ?? a.subjectUserId ?? "role"}{a.scopeCategory ? ` · ${a.scopeCategory}` : ""}</span>
                        <span className="flex items-center gap-2">
                          <Badge variant={a.status === "NORMAL" || a.status === "RESTORED" ? "muted-accessible" : "warning-accessible"}>{AUTHORITY_STATUS_LABEL[a.status] ?? a.status}</Badge>
                          {a.reason && <span className="text-muted-foreground">{a.reason}</span>}
                        </span>
                      </div>
                    ))}
                  </div>
                ) : <p className="text-xs text-muted-foreground mt-1">No budget-authority restrictions recorded.</p>}
              </section>

              {/* 9: Generated actions (advisory plan snapshot) */}
              <section className="border rounded-lg p-4 bg-card">
                <h2 className="font-bold mb-1">Generated actions <span className="text-xs font-normal text-muted-foreground">(advisory plan snapshot)</span></h2>
                <p className="text-xs text-muted-foreground mb-2">These are the advisory recommendations from the current plan snapshot. On reassessment they are persisted/linked as governed execution tasks — shown separately below.</p>
                {actions.length === 0 ? <p className="text-sm text-muted-foreground">No actions generated.</p> : (
                  <div className="space-y-2">
                    {actions.map((a: any, i: number) => (
                      <div key={i} className="border rounded p-3">
                        <div className="flex justify-between items-start">
                          <span className="font-semibold">{a.title}</span>
                          <Badge variant="muted-accessible">{DECISION_TYPE_LABEL[a.decisionType] ?? a.decisionType}</Badge>
                        </div>
                        <div className="text-xs text-muted-foreground mt-1">
                          {a.accountableRole} · review in {a.reviewInDays}d · impact: {a.expectedFinancialImpact}
                        </div>
                        {a.requiredProof && <div className="text-xs text-muted-foreground">Proof: {a.requiredProof}</div>}
                        {a.killRule && <div className="text-xs text-muted-foreground">Kill rule: {a.killRule}</div>}
                      </div>
                    ))}
                  </div>
                )}
              </section>

              {/* 9b: Execution tasks (persisted, governed owner action records) */}
              <section className="border-2 border-foreground/10 rounded-lg p-4 bg-card">
                <h2 className="font-bold mb-1">Execution tasks <span className="text-xs font-normal text-muted-foreground">(persisted · governed)</span></h2>
                <p className="text-xs text-muted-foreground mb-2">
                  Real persisted owner action records linked from the advisory actions above. These use the shared owner action lifecycle (proposed → assigned → in&nbsp;progress → completed), are workspace-scoped and audited, and completing one feeds budget learning. Reassessment links existing open tasks instead of duplicating them.
                </p>
                {tasks.length === 0 ? <p className="text-sm text-muted-foreground">No persisted execution tasks yet. They are created/linked when the plan is reassessed.</p> : (
                  <div className="space-y-2">
                    {tasks.map((t: any) => {
                      const open = t.status === "proposed" || t.status === "assigned" || t.status === "in_progress" || t.status === "blocked";
                      return (
                        <div key={t.id} className="border rounded p-3">
                          <div className="flex justify-between items-start gap-2">
                            <span className="font-semibold">{t.title}</span>
                            <Badge variant={TASK_STATUS_VARIANT[t.status] ?? "muted-accessible"}>{String(t.status).replace("_", " ")}</Badge>
                          </div>
                          <div className="text-xs text-muted-foreground mt-1">
                            {t.accountableRole} · {DECISION_TYPE_LABEL[t.decisionType] ?? t.decisionType}
                            {t.dueAt && <> · due {new Date(t.dueAt).toLocaleDateString()}</>}
                            {t.expectedFinancialImpact && <> · impact: {t.expectedFinancialImpact}</>}
                          </div>
                          {t.requiredProof && <div className="text-xs text-muted-foreground">Proof: {t.requiredProof}</div>}
                          <div className="text-xs text-muted-foreground">Verification: {t.verificationMethod}</div>
                          <div className="text-xs text-muted-foreground">Escalation: {t.escalationPath}</div>
                          {t.outcomeClass && <div className="text-xs text-muted-foreground">Outcome: {t.outcomeClass}{t.outcomeVerification ? ` · ${String(t.outcomeVerification).toLowerCase().replace(/_/g, " ")}` : ""}</div>}
                          {t.outcomeVerification === "DELEGATE_REPORTED" && (
                            <div className="mt-1 text-xs">
                              Reported by the person who executed it — not yet independently verified, and not used for learning.
                              {verifying === t.id ? (
                                <span className="inline-flex items-center gap-2 ml-2">
                                  <Input aria-label="Measured actual impact" inputMode="decimal" value={verifyValue} onChange={(e: React.ChangeEvent<HTMLInputElement>) => setVerifyValue(e.target.value)} />
                                  <Button onClick={() => verifyTaskOutcome(t.id)} disabled={busy}>Confirm verification</Button>
                                  <Button onClick={() => { setVerifying(null); setVerifyValue(""); }} disabled={busy}>Cancel</Button>
                                </span>
                              ) : <Button onClick={() => setVerifying(t.id)} disabled={busy}>Verify outcome</Button>}
                            </div>
                          )}
                          {t.assignedTo && <div className="text-xs text-muted-foreground">Delegated to a workspace member (see the audit trail for who performed each step).</div>}
                          {open && <ActionExposureControl kind="budget" actionId={t.id} disabled={busy} />}
                          {open && (
                            <div className="mt-2 flex flex-wrap gap-2">
                              {t.status === "proposed" && <Button onClick={() => updateTask(t.id, "assigned")} disabled={busy}>Assign</Button>}
                              {t.status === "assigned" && <Button onClick={() => updateTask(t.id, "in_progress")} disabled={busy}>Start</Button>}
                              {(t.status === "assigned" || t.status === "in_progress" || t.status === "blocked") && <Button onClick={() => updateTask(t.id, "completed")} disabled={busy}>Complete</Button>}
                              <Button onClick={() => updateTask(t.id, "cancelled")} disabled={busy}>Cancel</Button>
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </section>

              {/* What not to do */}
              {Array.isArray(plan?.whatNotToDo) && plan.whatNotToDo.length > 0 && (
                <section className="border rounded-lg p-4 bg-card">
                  <h2 className="font-bold mb-2">What not to do now</h2>
                  <ul className="space-y-1 text-sm">
                    {plan.whatNotToDo.map((w: string, i: number) => (<li key={i} className="text-muted-foreground">• {w}</li>))}
                  </ul>
                </section>
              )}

              {/* 9c: Working-capital ageing — owner-entered (manual / import-ready) */}
              <section className="border rounded-lg p-4 bg-card">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h2 className="font-bold">Working capital — receivables &amp; payables ageing</h2>
                  <Button onClick={() => setShowWcForm((s) => !s)}>{showWcForm ? "Cancel" : "Add receivable/payable"}</Button>
                </div>
                <p className="text-xs text-muted-foreground mt-1">
                  ⚠ Owner-entered, <strong>manual / import-ready</strong> data — NOT a live bank/accounting feed and not verified. This is your entered ledger, distinct from the governed budget recommendation above.
                </p>
                {!wcAgeing ? (
                  <p className="text-sm text-muted-foreground mt-2">No receivables/payables entered yet. Add items to see ageing buckets and collection/vendor warnings.</p>
                ) : (
                  <div className="mt-3 space-y-3">
                    {wcAgeing.collectionFirstRequired && (
                      <div className="rounded-md border border-destructive/30 bg-destructive/5 p-2 text-sm text-[var(--destructive-text)]">
                        Collection-first: receivables 90+ days overdue — collect before new discretionary/growth spend.
                      </div>
                    )}
                    {wcAgeing.vendorPressureRisk && (
                      <div className="rounded-md border border-warning/30 bg-warning/5 p-2 text-sm">
                        Vendor pressure: overdue payables create supply risk — negotiate terms or stage critical payments.
                      </div>
                    )}
                    {wcAgeing.growthBlockedByWorkingCapital && (
                      <div className="rounded-md border border-warning/30 bg-warning/5 p-2 text-sm">
                        Growth blocked by working capital — profit is not free cash while receivables are overdue.
                      </div>
                    )}
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <div>
                        <div className="text-xs uppercase text-muted-foreground mb-1">Receivables ageing</div>
                        <div className="flex flex-wrap gap-1">
                          {wcBuckets(wcAgeing.receivables).map(([label, amt]: any) => (
                            <Badge key={label} variant={label === "90+" && amt > 0 ? "destructive-accessible" : "muted-accessible"}>{label}: {Math.round(amt)}</Badge>
                          ))}
                        </div>
                      </div>
                      <div>
                        <div className="text-xs uppercase text-muted-foreground mb-1">Payables ageing</div>
                        <div className="flex flex-wrap gap-1">
                          {wcBuckets(wcAgeing.payables).map(([label, amt]: any) => (
                            <Badge key={label} variant={label === "90+" && amt > 0 ? "destructive-accessible" : "muted-accessible"}>{label}: {Math.round(amt)}</Badge>
                          ))}
                        </div>
                      </div>
                    </div>
                    {Array.isArray(wcAgeing.collectionPriority) && wcAgeing.collectionPriority.length > 0 && (
                      <div className="text-xs text-muted-foreground">
                        Highest-risk to collect: {wcAgeing.collectionPriority.slice(0, 3).map((c: any) => `${c.counterparty} (${Math.round(c.amount)}, ${c.bucket})`).join("; ")}
                      </div>
                    )}
                    <div className="text-xs text-muted-foreground">Data confidence: {CONFIDENCE_LABEL[wcAgeing.confidence] ?? wcAgeing.confidence} (manual/import — never auto-verified).</div>
                  </div>
                )}
                {showWcForm && (
                  <form onSubmit={submitWcItem} className="mt-3 space-y-3">
                    <Select name="kind" label="Type" options={[{ value: "receivable", label: "Receivable (owed to you)" }, { value: "payable", label: "Payable (you owe)" }]} />
                    <Input name="counterparty" label="Customer / vendor" required />
                    <Input name="amount" label="Amount" type="number" required />
                    <Input name="dueDate" label="Due date" type="date" />
                    <Button type="submit" disabled={busy}>{busy ? "Saving…" : "Save item"}</Button>
                  </form>
                )}
              </section>

              {/* 10: Owner override */}
              <section className="border rounded-lg p-4 bg-card">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h2 className="font-bold">Owner override</h2>
                  <Button onClick={() => setShowOverride((s) => !s)}>{showOverride ? "Cancel" : "Override this plan"}</Button>
                </div>
                <p className="text-xs text-muted-foreground mt-1">
                  You may override most recommendations — it is logged, risk-disclosed, and reassessed. Illegal/unsafe actions (unverified vendor bank change, statutory-reserve breach, unlawful employee action) are refused by the server.
                </p>
                {showOverride && (
                  <form onSubmit={submitOverride} className="mt-3 space-y-3">
                    <div className="rounded-md border border-warning/30 bg-warning/5 p-2 text-xs">
                      <strong>Risk:</strong> overriding the {mode ? (MODE_LABEL[mode] ?? mode) : mode} plan may accept the risk it was protecting against ({plan?.decisionType ? (DECISION_TYPE_LABEL[plan.decisionType] ?? plan.decisionType) : plan?.decisionType}: {plan?.nextBestAction}).
                    </div>
                    <Input name="reason" label="Override reason (required)" required />
                    <Input name="expectedConsequence" label="Expected consequence (required)" required />
                    <Input name="reviewInDays" label="Review in (days)" type="number" defaultValue="14" />
                    <Button type="submit" disabled={busy}>{busy ? "Submitting…" : "Submit override"}</Button>
                  </form>
                )}
              </section>
            </div>
          )}
        </>
      )}
    </PageContainer>
  );
}

// A-06: the whole page body is remounted per selected business so no previous-business state can survive a switch.
export default withBusinessScopeReset(OwnerBudgetPlanPageBody);
