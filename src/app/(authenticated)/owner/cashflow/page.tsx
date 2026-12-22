"use client";

import { ownerConfidencePhrase } from "@/domain/owner-spine/confidence-vocabulary";
import { assessScoreAvailability, presentScores } from "@/domain/owner-spine/score-availability";
import { CurrencySelect } from "@/components/owner/CurrencySelect";
import { DomainMainTargetContext } from "@/components/owner/DomainMainTargetContext";
import { VerificationEvidenceText } from "@/components/owner/VerificationEvidenceText";
import { canRecordOutcome } from "@/domain/founder-recovery/verification-evidence";
import { useCallback, useEffect, useRef, useState } from "react";
import { Badge, Button, Input, Select, CardDashboardSkeleton, PageHeader, PageContainer } from "@/ui/primitives";
import { BUSINESS_TYPE_OPTIONS } from "@/domain/owner-mode/owner-data-hub";
import { BusinessContextSelector } from "@/components/owner/BusinessContextSelector";
import { useActiveBusiness } from "@/context/active-business-context";
import { useBusinessBinding } from "@/lib/business-scope/use-business-binding";

import { humanizeMetricKey, humanizeEvidenceLine, ownerValueText } from "@/lib/metric-label";
import { presentDomainError } from "@/lib/owner-domain-error-presentation";
import { httpResponseErrorFromBody } from "@/lib/operator-safe-errors";
import { InProgressPeriodNotice } from "@/components/owner/InProgressPeriodNotice";
import { CashflowSnapshotFields } from "@/components/owner/cashflow/CashflowSnapshotFields";
import { OVERDRAFT_BANK_BALANCE_SENTENCE } from "@/domain/owner-cashflow/overdraft-copy";
import { CashflowEntryEditor } from "@/components/owner/cashflow/CashflowEntryEditor";
import { classifyCashflowWriteFailure, cashflowEditHrefFor, parseEditParam } from "@/domain/owner-cashflow/edit-flow";
import { CASHFLOW_PERIOD_EXISTS_MESSAGE } from "@/domain/owner-cashflow/amend";
/* eslint-disable @typescript-eslint/no-explicit-any, react-hooks/set-state-in-effect -- dynamic dashboard payloads are untyped; load() fetch-on-mount is intentional */

const SEVERITY_VARIANT: Record<string, "default-accessible" | "success-accessible" | "warning-accessible" | "destructive-accessible" | "muted-accessible"> = {
  low: "muted-accessible",
  medium: "default-accessible",
  high: "warning-accessible",
  critical: "destructive-accessible",
};
const SEVERITY_LABEL: Record<string, string> = {
  low: "Low",
  medium: "Medium",
  high: "High",
  critical: "Critical",
};
const FINDING_TYPE_LABEL: Record<string, string> = {
  opportunity: "Opportunity",
  risk: "Risk",
};

/**
 * Own-property-only lookup for a plain object literal used as a label/variant table. A bare
 * `map[key]` lookup is unsafe when `key` comes from server-controlled data: every plain JS
 * object inherits `Object.prototype` members (`constructor`, `toString`, `hasOwnProperty`,
 * `valueOf`, and, via the `__proto__` accessor, the prototype object itself), so a
 * findingType/severity value equal to one of those names can resolve to that inherited
 * function/object instead of `undefined` -- producing a value React cannot render, instead of
 * falling through to the existing raw-value fallback like any other unrecognized string. Same
 * pattern as src/components/owner/FindingCard.tsx's own `ownLookup` (PR #525) -- duplicated
 * locally here since this page defines its own local label maps rather than importing them.
 */
function ownLookup<T>(map: Record<string, T>, key: string | undefined): T | undefined {
  return key !== undefined && Object.prototype.hasOwnProperty.call(map, key) ? map[key] : undefined;
}

const VERIFY_VARIANT: Record<string, "default-accessible" | "success-accessible" | "warning-accessible" | "destructive-accessible" | "muted-accessible"> = {
  unverified: "muted-accessible",
  verified_improved: "success-accessible",
  verified_not_improved: "destructive-accessible",
  inconclusive: "warning-accessible",
  disputed: "warning-accessible",
};

const STATE_VARIANT: Record<string, "default-accessible" | "success-accessible" | "warning-accessible" | "destructive-accessible" | "muted-accessible"> = {
  SAFE: "success-accessible",
  WATCH: "default-accessible",
  AT_RISK: "warning-accessible",
  CRITICAL: "destructive-accessible",
  INSOLVENT_RISK: "destructive-accessible",
};

// Same raw-token leak as Money's SURVIVAL_LABEL (which this state's values are identical to) --
// this page's cashflowState badge and diagnosis-history rows never had a plain-language map.
const STATE_LABEL: Record<string, string> = {
  SAFE: "Safe",
  WATCH: "Watch",
  AT_RISK: "At risk",
  CRITICAL: "Critical",
  INSOLVENT_RISK: "Insolvency risk",
};

const VERIFY_LABEL: Record<string, string> = {
  unverified: "Not yet verified",
  verified_improved: "Verified — improved",
  verified_not_improved: "Verified — no improvement",
  inconclusive: "Inconclusive",
  disputed: "Disputed",
};

const ACTION_STATUS_LABEL: Record<string, string> = {
  proposed: "Proposed",
  assigned: "Assigned",
  in_progress: "In progress",
  completed: "Completed",
  blocked: "Blocked",
};

async function api(path: string, init?: RequestInit) {
  const res = await fetch(path, {
    ...init,
    headers: { "Content-Type": "application/json", ...(init?.headers || {}) },
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw httpResponseErrorFromBody(res.status, data);
  return data;
}

// Field names match cashflowSnapshotCreateSchema (Slice 5).
const CASHFLOW_FIELDS: Array<{ name: string; label: string }> = [
  { name: "cashInHand", label: "Cash in hand" },
  { name: "bankBalance", label: "Bank balance" },
  { name: "dailyCollections", label: "Daily collections" },
  { name: "receivables", label: "Receivables" },
  { name: "receivablesOverdue", label: "Receivables overdue" },
  { name: "payables", label: "Payables" },
  { name: "payablesOverdue", label: "Payables overdue" },
  { name: "upcomingEmi", label: "Upcoming EMI" },
  { name: "rentDue", label: "Rent due" },
  { name: "salaryDue", label: "Salary due" },
  { name: "vendorDue", label: "Vendor due" },
  { name: "taxDue", label: "Tax due" },
  { name: "ownerWithdrawal", label: "Owner withdrawal" },
];

export default function OwnerCashflowPage() {
  const { businesses, activeBusinessId, needsBusinessRecovery, setActiveBusinessId, refreshBusinesses, loading: contextLoading } = useActiveBusiness();
  const [dashboard, setDashboard] = useState<any | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [showBusinessForm, setShowBusinessForm] = useState(false);
  const [showSnapshotForm, setShowSnapshotForm] = useState(false);
  // The business selected right now: a mutation started for another business must not reload (and so overwrite) the current one.
  const activeIdRef = useRef<string | null>(activeBusinessId);
  useEffect(() => { activeIdRef.current = activeBusinessId; }, [activeBusinessId]);
  // The snapshot form stays bound to the business it was opened for (A-06): a later selector change can never silently retarget the save.
  const snapshotBinding = useBusinessBinding();
  // Arriving from the first read: the period the read covers, so a balance added here counts toward that read.
  const [prefillPeriod, setPrefillPeriod] = useState<{ start: string; end: string } | null>(null);
  // `?edit=<id>`: edit the figures of an existing entry (the entry's current values are shown first).
  const [editId, setEditId] = useState<string | null>(null);
  const [fromFirstRun, setFromFirstRun] = useState(false);
  // A create was refused because the period already has an entry: offer that entry for editing instead.
  const [existingEntry, setExistingEntry] = useState<{ id: string; message: string } | null>(null);
  useEffect(() => {
    const q = new URLSearchParams(window.location.search);
    setFromFirstRun(q.get("returnTo") === "first-run");
    const edit = parseEditParam(q.get("edit"));
    if (edit) { setEditId(edit); return; }
    const start = q.get("periodStart") ?? "";
    const end = q.get("periodEnd") ?? "";
    const iso = /^\d{4}-\d{2}-\d{2}$/;
    if (iso.test(start) && iso.test(end) && start <= end) {
      setPrefillPeriod({ start, end });
      setShowSnapshotForm(true);
    }
  }, []);
  const requestSeq = useRef(0);

  const load = useCallback(async (businessId: string, opts: { silent?: boolean } = {}) => {
    const seq = ++requestSeq.current;
    // A silent refresh keeps the page (and an open editor with its "saved" message) on screen instead of the skeleton.
    if (!opts.silent) setLoading(true);
    setError(null);
    try {
      const data = await api(`/api/owner/cashflow/dashboard?businessId=${businessId}`);
      if (requestSeq.current !== seq) return;
      setDashboard(data);
    } catch (e) {
      if (requestSeq.current !== seq) return;
      setError(presentDomainError(e, "load"));
    } finally {
      if (requestSeq.current === seq) setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (contextLoading) return;
    if (needsBusinessRecovery) return;
    if (!activeBusinessId) { setDashboard(null); setLoading(false); return; }
    void load(activeBusinessId);
  }, [contextLoading, activeBusinessId, needsBusinessRecovery, load]);

  const onSwitchBusiness = useCallback((id: string) => {
    setLoading(true);
    setActiveBusinessId(id);
  }, [setActiveBusinessId]);

  async function createBusiness(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    const fd = new FormData(e.currentTarget);
    try {
      // Cashflow reuses OwnerBusiness; create via the shared recovery businesses route.
      const created = await api("/api/owner/recovery/businesses", {
        method: "POST",
        body: JSON.stringify({
          name: fd.get("name"),
          businessType: fd.get("businessType"),
          location: fd.get("location") || undefined,
          currency: fd.get("currency"),
          b2cSupported: fd.get("b2cSupported") === "yes",
          b2bSupported: fd.get("b2bSupported") === "yes",
        }),
      });
      setShowBusinessForm(false);
      setActiveBusinessId(created.id);
      await refreshBusinesses();
    } catch (e) {
      setError(presentDomainError(e, "save"));
    } finally {
      setBusy(false);
    }
  }

  function toggleSnapshotForm() {
    if (showSnapshotForm) { snapshotBinding.clear(); setShowSnapshotForm(false); }
    else { snapshotBinding.bind(activeBusinessId); setShowSnapshotForm(true); }
  }

  async function addSnapshot(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const targetBusinessId = snapshotBinding.boundBusinessId ?? activeBusinessId;
    if (!targetBusinessId) return;
    setBusy(true);
    setError(null);
    const fd = new FormData(e.currentTarget);
    const body: Record<string, unknown> = {
      periodStart: fd.get("periodStart"),
      periodEnd: fd.get("periodEnd"),
      currency: currentBusiness?.currency || fd.get("currency") || "INR",
    };
    const model = fd.get("businessModel");
    if (model && typeof model === "string" && model.trim()) body.businessModel = model;
    for (const f of CASHFLOW_FIELDS) {
      const v = fd.get(f.name);
      if (v && typeof v === "string" && v.trim()) body[f.name] = parseFloat(v);
    }
    try {
      const res = await fetch(`/api/owner/cashflow/businesses/${targetBusinessId}/snapshots`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        // The server's machine code decides: an existing entry for this period is OPENED for editing, never retried as an add.
        const failure = classifyCashflowWriteFailure(res.status, data);
        if (failure.kind === "PERIOD_EXISTS" && failure.snapshotId) {
          setExistingEntry({ id: failure.snapshotId, message: failure.message || CASHFLOW_PERIOD_EXISTS_MESSAGE });
          return;
        }
        throw httpResponseErrorFromBody(res.status, data);
      }
      setExistingEntry(null);
      snapshotBinding.clear();
      setShowSnapshotForm(false);
      if (activeIdRef.current === targetBusinessId) await load(targetBusinessId);
    } catch (e) {
      setError(presentDomainError(e, "save"));
    } finally {
      setBusy(false);
    }
  }

  function openEntryForEdit(id: string) {
    setExistingEntry(null);
    setShowSnapshotForm(false);
    setEditId(id);
    window.history.replaceState(null, "", cashflowEditHrefFor(id, fromFirstRun));
  }

  function closeEditor() {
    setEditId(null);
    window.history.replaceState(null, "", fromFirstRun ? "/owner/cashflow?returnTo=first-run" : "/owner/cashflow");
  }

  async function runDiagnosis() {
    if (!activeBusinessId || !dashboard?.latestSnapshot) return;
    setBusy(true);
    setError(null);
    try {
      await api(`/api/owner/cashflow/businesses/${activeBusinessId}/diagnoses`, {
        method: "POST",
        body: JSON.stringify({ snapshotId: dashboard.latestSnapshot.id }),
      });
      if (activeIdRef.current === activeBusinessId) await load(activeBusinessId);
    } catch (e) {
      setError(presentDomainError(e, "action"));
    } finally {
      setBusy(false);
    }
  }

  async function updateAction(action: any, status: string) {
    if (!activeBusinessId) return;
    setBusy(true);
    setError(null);
    try {
      const body: Record<string, unknown> = { status };
      if (status === "completed") {
        body.completionNotes = window.prompt("Completion notes:") || "";
        const ev = window.prompt("Completion evidence:") || "";
        body.completionEvidence = ev ? [ev] : [];
      }
      await api(`/api/owner/cashflow/actions/${action.id}`, {
        method: "PATCH",
        body: JSON.stringify(body),
      });
      if (activeIdRef.current === activeBusinessId) await load(activeBusinessId);
    } catch (e) {
      setError(presentDomainError(e, "action"));
    } finally {
      setBusy(false);
    }
  }

  async function verifyAction(action: any) {
    if (!activeBusinessId) return;
    setBusy(true);
    setError(null);
    try {
      const beforeRaw = window.prompt(
        action.measuredBaseline == null
          ? `BEFORE value for ${humanizeMetricKey(action.verificationMetric)} (not measured by the diagnosis — required):`
          : `BEFORE value for ${humanizeMetricKey(action.verificationMetric)} (measured: ${action.measuredBaseline}; leave blank to use it — a different value is recorded as owner-reported):`
      );
      if (beforeRaw === null) { setBusy(false); return; }
      const afterRaw = window.prompt(`AFTER value for ${humanizeMetricKey(action.verificationMetric)}:`);
      if (afterRaw === null) { setBusy(false); return; }
      const dir = window.prompt("Target direction (up / down):", "down");
      if (dir === null) { setBusy(false); return; }
      // Strict parse: blank = not given; anything else must be a plain number ("₹1200" or "1,200"
      // must not silently become "not given" and be recorded against the measured baseline).
      const beforeValue = beforeRaw.trim() === "" ? null : Number(beforeRaw.trim());
      const afterValue = afterRaw.trim() === "" ? null : Number(afterRaw.trim());
      if ((beforeValue !== null && !Number.isFinite(beforeValue)) || (afterValue !== null && !Number.isFinite(afterValue))) {
        setError("Enter plain numbers only (no currency symbols or thousands separators).");
        setBusy(false);
        return;
      }
      await api(`/api/owner/cashflow/actions/${action.id}/verify`, {
        method: "POST",
        body: JSON.stringify({
          beforeValue,
          afterValue,
          targetDirection: dir === "up" ? "up" : "down",
        }),
      });
      if (activeIdRef.current === activeBusinessId) await load(activeBusinessId);
    } catch (e) {
      setError(presentDomainError(e, "action"));
    } finally {
      setBusy(false);
    }
  }

  if (contextLoading || loading) return <CardDashboardSkeleton label="Loading your cash flow information" />;
  if (needsBusinessRecovery) return (
    <PageContainer>
      <p>Your previously selected business is no longer available. Choose a business to continue.</p>
      <BusinessContextSelector businesses={businesses} selectedId={null} onChange={onSwitchBusiness} />
    </PageContainer>
  );

  const currentBusiness = businesses.find((b) => b.id === activeBusinessId) || null;
  const cycle = dashboard?.latestCycle ?? null;
  const score = dashboard?.domainScore ?? null;
  const missing: string[] = dashboard?.missingCriticalData ?? [];
  const cashPosition: { judged: boolean; complete: boolean; missing: string[] } | null = dashboard?.cashPosition ?? null;

  return (
    <PageContainer>
      <div className="mb-6">
        <PageHeader
          title="Owner Cashflow"
          description="Survive the next 30 days: who owes you, what to pay first, where cash leaks — with the single highest-impact cash move and verification."
          actions={<Button onClick={() => setShowBusinessForm((s) => !s)}>+ New business</Button>}
        />
      </div>

      {error && (
        <div
          role="alert"
          data-testid="cashflow-page-error"
          className="mb-4 rounded-md border border-destructive/20 bg-destructive/5 p-3 text-sm text-[var(--destructive-text)]"
        >
          {error}
        </div>
      )}

      {showBusinessForm && (
        <form onSubmit={createBusiness} className="mb-6 border rounded-lg p-4 bg-card space-y-3">
          <h2 className="font-semibold">Create a business</h2>
          <div className="grid grid-cols-2 gap-3">
            <Input name="name" label="Business name" required />
            <Select
              name="businessType"
              label="Business type"
              required
              options={[...BUSINESS_TYPE_OPTIONS]}
            />
            <Input name="location" label="Location" />
            <CurrencySelect />
            <Select name="b2cSupported" label="B2C supported" options={[{ value: "yes", label: "Yes" }, { value: "no", label: "No" }]} />
            <Select name="b2bSupported" label="B2B supported" options={[{ value: "no", label: "No" }, { value: "yes", label: "Yes" }]} />
          </div>
          <Button type="submit" disabled={busy}>{busy ? "Saving…" : "Create business"}</Button>
        </form>
      )}

      {businesses.length === 0 ? (
        <div className="border rounded-lg p-8 text-center text-muted-foreground">
          No businesses yet. Create your first business to begin a cashflow diagnosis.
        </div>
      ) : (
        <>
          <div className="mb-6 flex flex-wrap items-end gap-3">
            <BusinessContextSelector
              businesses={businesses}
              selectedId={activeBusinessId}
              onChange={onSwitchBusiness}
            />
            <Button onClick={toggleSnapshotForm} disabled={!activeBusinessId}>
              + Add cashflow snapshot
            </Button>
            <Button onClick={runDiagnosis} disabled={!activeBusinessId || !dashboard?.latestSnapshot || busy} title={dashboard?.latestSnapshotDiagnosis?.current ? "These figures were already diagnosed. Re-run if something changed." : undefined}>
              {dashboard?.latestSnapshotDiagnosis?.current ? "Re-run cashflow diagnosis" : "Run cashflow diagnosis"}
            </Button>
          </div>

          {editId && (
            <CashflowEntryEditor
              key={editId}
              snapshotId={editId}
              onClose={closeEditor}
              onSaved={() => { if (activeBusinessId) void load(activeBusinessId, { silent: true }); }}
            />
          )}

          {existingEntry && (
            <div role="alert" className="mb-6 rounded-md border border-border bg-card p-4 text-sm" data-testid="cashflow-period-exists">
              <p className="font-medium text-foreground">{existingEntry.message}</p>
              <Button type="button" className="mt-3 min-h-11" onClick={() => openEntryForEdit(existingEntry.id)} data-testid="cashflow-open-existing">
                Edit the existing entry
              </Button>
            </div>
          )}

          {showSnapshotForm && !editId && (
            <form onSubmit={addSnapshot} className="mb-6 border rounded-lg p-4 bg-card space-y-3">
              {snapshotBinding.boundBusinessId && !snapshotBinding.isCurrent(activeBusinessId) && (
                <p role="status" className="text-sm rounded bg-muted p-2">
                  This entry is for <strong>{businesses.find((b) => b.id === snapshotBinding.boundBusinessId)?.name ?? "the business you started it in"}</strong>, not the business now selected. It will be saved there.
                </p>
              )}
              <h2 className="font-semibold">
                Cashflow snapshot {currentBusiness ? `(${currentBusiness.currency})` : ""}
              </h2>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <Input key={`ps-${prefillPeriod?.start ?? ""}`} name="periodStart" label="Period start" type="date" defaultValue={prefillPeriod?.start} required />
                <Input key={`pe-${prefillPeriod?.end ?? ""}`} name="periodEnd" label="Period end" type="date" defaultValue={prefillPeriod?.end} required />
                <Select
                  name="businessModel"
                  label="Business model"
                  options={[
                    { value: "", label: "—" },
                    { value: "service", label: "Service" },
                    { value: "inventory", label: "Inventory / retail" },
                    { value: "hybrid", label: "Hybrid" },
                  ]}
                />
              </div>
              <CashflowSnapshotFields fields={CASHFLOW_FIELDS} essentialFirst={prefillPeriod !== null} />
              {prefillPeriod && (
                <p className="text-xs text-muted-foreground" data-testid="cashflow-prefilled-period">
                  These dates are the period your first read covers, so what you add here counts toward it.
                </p>
              )}
              <p className="text-xs text-muted-foreground">
                Leave fields blank if unknown — missing data is reported, never invented.
              </p>
              <Button type="submit" disabled={busy}>{busy ? "Saving…" : "Save snapshot"}</Button>
            </form>
          )}

          {/* dashboard is set only on a successful load() and is never reset to null on failure
              (see load()'s catch block above), so `dashboard === null` here means only "no
              successful response yet" -- distinct from a successful response confirming no
              snapshot data. Unlike Group A (Finance/Operations/Sales), `businesses` above comes
              from the independently loaded ActiveBusinessContext, not from `dashboard` -- the
              outer `businesses.length === 0` branch is unaffected by this gate. A failed initial
              load must never render "No cashflow snapshot yet." next to the error banner above:
              that would present unverified emptiness as a fact. A failure AFTER a prior success
              leaves dashboard (and this whole section) exactly as it was -- unaffected. */}
          <InProgressPeriodNotice periodState={dashboard?.latestSnapshotPeriodState} periodEnd={dashboard?.latestSnapshot?.periodEnd} hasCompletedReading={Boolean(dashboard?.hasData)} diagnosis={dashboard?.latestSnapshotDiagnosis ?? null} provisionalSafetyImplemented />
          <DomainMainTargetContext domain="cashflow" businessId={dashboard?.selectedBusinessId} revision={dashboard} />

          {dashboard === null ? null : !dashboard.hasData ? (
            <div className="border rounded-lg p-8 text-center text-muted-foreground">
              {dashboard.latestSnapshotDiagnosis?.current
                ? "These figures were already diagnosed. Their period is still in progress, so the result is provisional (see the note above) and there is no completed reading yet — it appears here once a completed period is diagnosed."
                : dashboard.latestSnapshot
                ? "Snapshot recorded. Click “Run cashflow diagnosis” to generate findings and an action plan."
                : "No cashflow snapshot yet. Add a snapshot, then run a cashflow diagnosis."}
            </div>
          ) : (
            <CashflowCycleView
              cycle={cycle}
              score={score}
              missing={missing}
              cashPosition={cashPosition}
              recommended={dashboard.recommendedNextAction}
              history={dashboard.cycleHistory}
              busy={busy}
              onUpdateAction={updateAction}
              onVerifyAction={verifyAction}
            />
          )}
        </>
      )}
    </PageContainer>
  );
}

function CashflowCycleView({
  cycle,
  score,
  missing,
  cashPosition,
  recommended,
  history,
  busy,
  onUpdateAction,
  onVerifyAction,
}: {
  cycle: any;
  score: any;
  missing: string[];
  cashPosition: { judged: boolean; complete: boolean; missing: string[] } | null;
  recommended: any;
  history: any[];
  busy: boolean;
  onUpdateAction: (a: any, s: string) => void;
  onVerifyAction: (a: any) => void;
}) {
  const state = score?.cashflowState ?? cycle.cashflowState;
  // UNKNOWN cash or bank balance is never "healthy / zero danger": the same spine rule as Money decides whether these
  // are shown as scores. An unconfirmed cash position (the engine already declines to judge cash safety) is a withheld conclusion.
  const scoreAvailability = assessScoreAvailability({
    dataConfidenceScore: score?.dataConfidenceScore ?? cycle.dataConfidenceScore ?? 0,
    missingCritical: missing,
    withheldConclusions: cashPosition && !cashPosition.complete ? Math.max(1, cashPosition.missing.length) : 0,
  });
  const presentedScores = presentScores(
    {
      health: Number(score?.healthScore ?? cycle.healthScore ?? 0),
      risk: Number(score?.riskScore ?? cycle.dangerScore ?? 0),
      opportunity: Number(score?.opportunityScore ?? cycle.opportunityScore ?? 0),
    },
    scoreAvailability,
    { health: "Health", risk: "Danger", opportunity: "Opportunity" },
  );
  return (
    <div className="space-y-6">
      <div className="border rounded-lg p-4 bg-card flex items-center justify-between">
        <div>
          <div className="text-xs uppercase text-muted-foreground">Latest diagnosis · cycle #{cycle.sequenceNumber}</div>
          <div className="text-lg font-semibold tabular-nums">
            {presentedScores.scores.map((s) => `${s.label} ${s.value}`).join(" · ")}
          </div>
          {presentedScores.note && (
            <p className="mt-1 text-sm font-normal text-foreground" data-testid="cashflow-score-availability-note">{presentedScores.note}</p>
          )}
        </div>
        <div className="text-right">
          <Badge variant={STATE_VARIANT[state] || "muted-accessible"}>{STATE_LABEL[state] ?? state}</Badge>
          <div className="text-xs text-muted-foreground mt-1">
            data completeness {Math.round(score?.dataConfidenceScore ?? cycle.dataConfidenceScore)}/100
          </div>
        </div>
      </div>

      {cashPosition && cashPosition.judged && !cashPosition.complete && (
        <div role="status" className="rounded-md border border-warning/30 bg-warning/5 p-3 text-sm" data-testid="cash-position-incomplete">
          <strong>Total cash isn&apos;t confirmed yet.</strong>{" "}
          Your {cashPosition.missing.map((m) => (m === "bankBalance" ? "bank balance" : "cash in hand")).join(" and ")} {cashPosition.missing.length > 1 ? "are" : "is"} not recorded in this check, so
          OpsIQ does not show a cash runway or cash-pressure figures and does not treat this reading as a measure of cash safety or cash danger.
          Record a Cash flow check with both cash in hand and the bank balance (enter 0 if there is none), then re-run the diagnosis. {OVERDRAFT_BANK_BALANCE_SENTENCE}
        </div>
      )}

      {missing.length > 0 && (
        <div className="rounded-md border border-warning/30 bg-warning/5 p-3 text-sm">
          <strong>Missing critical data:</strong> {missing.map(humanizeMetricKey).join(", ")} — provide these to raise confidence.
        </div>
      )}

      {recommended && (
        <div className="border rounded-lg p-4 bg-card">
          <div className="text-xs uppercase text-muted-foreground">Next step within Cash flow (local to this area — your overall main target is on Home)</div>
          <div className="font-semibold">{recommended.title}</div>
          <p className="text-xs text-muted-foreground">{recommended.description}</p>
          {recommended.localStepSource === "domain_action" && (
            <p className="text-xs text-muted-foreground">
              priority {Math.round(recommended.priorityScore)} · impact {Math.round(recommended.expectedImpactScore)} · effort {Math.round(recommended.effortScore)}{recommended.verificationMetric ? ` · verify via ${humanizeMetricKey(recommended.verificationMetric)}` : ""}
            </p>
          )}
        </div>
      )}

      <section className="border rounded-lg p-4 bg-card">
        <h2 className="font-bold mb-3">Findings ({cycle.findings.length})</h2>
        {cycle.findings.length === 0 && <p className="text-sm text-muted-foreground">No cashflow issues detected.</p>}
        <div className="space-y-3">
          {cycle.findings.map((f: any) => (
            <div key={f.id} className="border-l-4 pl-3 py-1" style={{ borderColor: f.findingType === "opportunity" ? "#16a34a" : "#f59e0b" }}>
              <div className="flex justify-between">
                <span className="font-semibold">{f.title}</span>
                <span className="flex gap-1">
                  <Badge variant="muted-accessible">{ownLookup(FINDING_TYPE_LABEL, f.findingType) ?? f.findingType}</Badge>
                  <Badge variant={ownLookup(SEVERITY_VARIANT, f.severity)}>{ownLookup(SEVERITY_LABEL, f.severity) ?? f.severity}</Badge>
                </span>
              </div>
              <p className="text-xs text-muted-foreground">{f.summary}</p>
              <p className="text-xs text-muted-foreground">
                <strong>Metric:</strong> {humanizeMetricKey(f.sourceMetric)} = {ownerValueText(f.sourceValue)}{f.threshold !== null && f.threshold !== undefined ? <> (threshold {ownerValueText(f.threshold)})</> : null} · {ownerConfidencePhrase(Math.round((f.confidence ?? 0) * 100))} — a heuristic rating, not a probability
              </p>
              {Array.isArray(f.evidence) && f.evidence.length > 0 && (
                <p className="text-xs text-muted-foreground"><strong>Evidence:</strong> {f.evidence.map(humanizeEvidenceLine).join("; ")}</p>
              )}
              {f.verificationMetric && (
                <p className="text-xs text-muted-foreground"><strong>Verify via:</strong> {humanizeMetricKey(f.verificationMetric)}</p>
              )}
            </div>
          ))}
        </div>
      </section>

      <section className="border rounded-lg p-4 bg-card">
        <h2 className="font-bold mb-3">Cashflow actions ({cycle.actions.length})</h2>
        <div className="space-y-3">
          {cycle.actions.map((a: any) => {
            const latestVerification = a.verifications?.[0];
            return (
              <div key={a.id} className="border rounded p-3">
                <div className="flex justify-between items-start">
                  <div>
                    <div className="font-semibold">{a.title}</div>
                    {a.carriedFromCycleSequence != null && (
                      <div className="text-xs text-muted-foreground">{a.completedEarlier ? "Completed in cycle #" : "Still open from cycle #"}{a.carriedFromCycleSequence}
                        {a.stillFlaggedByLatestDiagnosis === false && " — the latest diagnosis no longer flags this; finish or cancel it"}
                        {a.completedEarlier && " — a newer proposal for the same step is not shown as new work until newer figures show it is needed again"}
                      </div>
                    )}
                    <div className="text-xs text-muted-foreground">
                      {a.ownerRole} · priority {Math.round(a.priorityScore)} · ~{a.expectedTimeframeDays}d
                    </div>
                  </div>
                  <Badge variant="muted-accessible">{ACTION_STATUS_LABEL[a.status] ?? a.status}</Badge>
                </div>
                <p className="text-xs text-muted-foreground mt-1">{a.description}</p>
                <p className="text-xs text-muted-foreground">
                  Verify <strong>{humanizeMetricKey(a.verificationMetric)}</strong> — {humanizeEvidenceLine(a.verificationMethod ?? "")}
                </p>
                <div className="flex gap-2 mt-2 flex-wrap">
                  {a.status === "proposed" && <Button onClick={() => onUpdateAction(a, "assigned")} disabled={busy}>Assign</Button>}
                  {a.status === "assigned" && <Button onClick={() => onUpdateAction(a, "in_progress")} disabled={busy}>Start</Button>}
                  {a.status === "in_progress" && <Button onClick={() => onUpdateAction(a, "completed")} disabled={busy}>Complete</Button>}
                  {a.status === "in_progress" && <Button onClick={() => onUpdateAction(a, "blocked")} disabled={busy}>Block</Button>}
                  {canRecordOutcome(a.status) && <Button onClick={() => onVerifyAction(a)} disabled={busy}>Verify outcome</Button>}
                </div>
                {latestVerification && (
                  <div className="mt-2 text-xs">
                    <Badge variant={VERIFY_VARIANT[latestVerification.status] || "muted-accessible"}>
                      {VERIFY_LABEL[latestVerification.status] ?? latestVerification.status}
                    </Badge>{" "}
                    <VerificationEvidenceText verification={latestVerification} />
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </section>

      <section className="border rounded-lg p-4 bg-card">
        <h2 className="font-bold mb-3">Diagnosis history</h2>
        <div className="space-y-1 text-sm">
          {history.map((c: any) => (
            <div key={c.id} className="flex justify-between border-b py-1">
              <span>Cycle #{c.sequenceNumber} — {new Date(c.createdAt).toLocaleDateString()}</span>
              <span className="text-muted-foreground">
                {STATE_LABEL[c.cashflowState] ?? c.cashflowState} · {c.findingCount} findings · {c.actionCount} actions
              </span>
            </div>
          ))}
        </div>
      </section>
    </div>
  );
}
