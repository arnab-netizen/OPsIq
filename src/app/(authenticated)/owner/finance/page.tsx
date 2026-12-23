"use client";

import { periodLabel } from "@/domain/owner-first-run/first-money-read";
import type { ProfitPosition } from "@/domain/owner-finance/profit-position";
import { assessScoreAvailability, presentScores, type ScoreAvailability } from "@/domain/owner-spine/score-availability";
import { CurrencySelect } from "@/components/owner/CurrencySelect";
import { DomainDataGapNotice, DomainMainTargetContext } from "@/components/owner/DomainMainTargetContext";
import { InProgressPeriodNotice } from "@/components/owner/InProgressPeriodNotice";
import { MandatoryVerificationControl } from "@/components/owner/finance/MandatoryVerificationControl";
import { VerificationEvidenceText } from "@/components/owner/VerificationEvidenceText";
import { classifyVerificationIndependence } from "@/domain/owner-finance/verification-independence";
import { canRecordOutcome } from "@/domain/founder-recovery/verification-evidence";
import { useCallback, useEffect, useRef, useState } from "react";
import { Badge, Button, Input, Select, CardDashboardSkeleton, PageHeader, PageContainer } from "@/ui/primitives";
import { BUSINESS_TYPE_OPTIONS } from "@/domain/owner-mode/owner-data-hub";
import { BusinessContextSelector } from "@/components/owner/BusinessContextSelector";
import { OWNER_CONFIDENCE_CONCEPT, ownerConceptScorePhrase } from "@/domain/owner-spine/confidence-vocabulary";
import { ownerMissingItems } from "@/domain/owner-spine/owner-field-labels";
import { FindingCard } from "@/components/owner/FindingCard";
import { DiagnosisEmptyState } from "@/components/owner/DiagnosisEmptyState";
import {
  CompletionActionForm,
  VerificationActionForm,
  type CompletionValues,
  type VerificationValues,
} from "@/components/owner/DomainActionInlineForms";
import { useActiveBusiness } from "@/context/active-business-context";
import { humanizeMetricKey, humanizeEvidenceLine } from "@/lib/metric-label";
import { getVerificationDirection } from "@/domain/owner-mode/verification-direction";
import { formatHumanDate } from "@/lib/format-human-date";
import { httpResponseErrorFromBody } from "@/lib/operator-safe-errors";
import { presentDomainError } from "@/lib/owner-domain-error-presentation";
import { QuickFinancialPicture } from "@/components/owner/QuickFinancialPicture";
import { EVIDENCE_QUALITIES, EVIDENCE_QUALITY_LABEL } from "@/domain/owner-finance/evidence-quality";
import { ServiceEconomicsPanel } from "@/components/owner/finance/ServiceEconomicsPanel";
import { ActionExposureControl } from "@/components/owner/finance/ActionExposureControl";
import { FinancePeriodEditor } from "@/components/owner/finance/FinancePeriodEditor";
import { FinanceRecordedPeriods, periodTextOf } from "@/components/owner/finance/FinanceRecordedPeriods";
import { presentSnapshotFormError, type SnapshotFormError } from "@/domain/owner-finance/snapshot-form-errors";
import { listFinanceSnapshots } from "@/lib/owner-finance-client";
import { financeActionDecisionNote } from "@/domain/owner-finance/action-decision-note";
import { ADVANCED_FIELD_NAMES, FINANCE_FIELDS, IMPROVE_GROUPS, QUICK_FIELD_NAMES, financeField } from "@/domain/owner-finance/snapshot-fields";
import { Disclosure } from "@/ui/primitives";
import { BankBalanceEntryLink } from "@/components/owner/BankBalanceEntryLink";
import { presentBankBalanceActionText } from "@/domain/owner-finance/bank-balance-entry";

/* eslint-disable @typescript-eslint/no-explicit-any, react-hooks/set-state-in-effect -- dynamic dashboard payloads are untyped; load() fetch-on-mount is intentional */

const VERIFY_VARIANT: Record<string, "default-accessible" | "success-accessible" | "warning-accessible" | "destructive-accessible" | "muted-accessible"> = {
  unverified: "muted-accessible",
  verified_improved: "success-accessible",
  verified_not_improved: "destructive-accessible",
  inconclusive: "warning-accessible",
  disputed: "warning-accessible",
};
const VERIFY_LABEL: Record<string, string> = {
  unverified: "Not yet verified",
  verified_improved: "Verified — improved",
  verified_not_improved: "Verified — no improvement",
  inconclusive: "Inconclusive",
  disputed: "Disputed",
};

const SURVIVAL_VARIANT: Record<string, "default-accessible" | "success-accessible" | "warning-accessible" | "destructive-accessible" | "muted-accessible"> = {
  SAFE: "success-accessible",
  WATCH: "default-accessible",
  AT_RISK: "warning-accessible",
  CRITICAL: "destructive-accessible",
  INSOLVENT_RISK: "destructive-accessible",
};

// The survival-state badge previously rendered the raw enum token verbatim (e.g. "AT_RISK",
// "INSOLVENT_RISK" with the underscore intact) -- every other owner-facing survival-state badge
// in the app (MinimumOwnerCockpit's SURVIVAL_LABEL) already goes through a plain-language map;
// this page just never had one.
const SURVIVAL_LABEL: Record<string, string> = {
  SAFE: "Safe",
  WATCH: "Watch",
  AT_RISK: "At risk",
  CRITICAL: "Critical",
  INSOLVENT_RISK: "Insolvency risk",
};

// Same raw-token leak as SURVIVAL_LABEL above, on the finance action status badge
// ("in_progress" rendered with its underscore intact).
// UX-04B hostile-audit correction: this map omitted "cancelled", one of the six literals in the
// shared RECOVERY_ACTION_STATUSES source of truth (src/domain/founder-recovery/action-status.ts)
// -- a cancelled action would otherwise fall through to the raw status literal, the exact leak
// class this map exists to close. The original UX-04A/UX-04B claim that Money already had
// complete coverage was incorrect; corrected here alongside Operations (Sales already had it).
const ACTION_STATUS_LABEL: Record<string, string> = {
  proposed: "Proposed",
  assigned: "Assigned",
  in_progress: "In progress",
  completed: "Completed",
  blocked: "Blocked",
  cancelled: "Cancelled",
};

// P1-1/P2-2: the diagnosis button's label and title are derived from diagnosisTargetReason and the
// target's own diagnosis state — never a fixed "Run finance diagnosis" string, and never permanently
// disabled once diagnosed (a completed/amended evidence re-run is always available).
function financeDiagnosisButtonLabel(dashboard: { diagnosisTargetReason?: string | null; latestSnapshotDiagnosis?: { current?: boolean } | null } | null): string {
  const reason = dashboard?.diagnosisTargetReason ?? null;
  const diagnosed = Boolean(dashboard?.latestSnapshotDiagnosis?.current);
  if (reason === "provisional") return "Diagnose current period (provisional)";
  if (reason === "amended" && !diagnosed) return "Re-run Finance diagnosis on corrected figures";
  if (diagnosed) return "Re-run finance diagnosis";
  return "Run finance diagnosis";
}

function financeDiagnosisButtonTitle(dashboard: {
  latestSnapshotDiagnosis?: { current?: boolean; dependenciesChanged?: boolean } | null;
} | null): string | undefined {
  const diag = dashboard?.latestSnapshotDiagnosis;
  if (!diag?.current) return undefined;
  if (diag.dependenciesChanged) {
    return "New evidence (bank balance or debt details) is available since this diagnosis ran. Re-running is recommended.";
  }
  return "These figures were already diagnosed. Re-run if something changed.";
}

async function api(path: string, init?: RequestInit) {
  const res = await fetch(path, {
    ...init,
    headers: { "Content-Type": "application/json", ...(init?.headers || {}) },
  });
  const data = await res.json().catch(() => ({}));
  // Keep the HTTP status + server message + field errors (a plain Error loses them) and the parsed body, whose machine
  // `code` / `snapshotId` the snapshot form branches on.
  if (!res.ok) throw Object.assign(httpResponseErrorFromBody(res.status, data), { responseBody: data });
  return data;
}

// P0-D: minimal local draft persistence for the unfinished "Add financial snapshot" form, keyed
// per business so switching business never leaks one business's unsaved draft into another. Only
// the fields the mission scopes are persisted (no full 27-field form, no submitted/response data),
// storage is best-effort (private browsing / quota can throw), and a malformed stored value fails
// closed to "no draft" rather than crashing the page.
const DRAFT_FIELDS = ["periodStart", "periodEnd", "businessModel", "revenue", "fixedCosts", "variableCosts", "cashOnHand"] as const;
type DraftField = (typeof DRAFT_FIELDS)[number];
type FinanceDraft = Partial<Record<DraftField, string>>;

function financeDraftKey(businessId: string) {
  return `opsiq:finance-draft:${businessId}`;
}

function readFinanceDraft(businessId: string): FinanceDraft | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem(financeDraftKey(businessId));
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    const draft: FinanceDraft = {};
    for (const field of DRAFT_FIELDS) {
      const v = (parsed as Record<string, unknown>)[field];
      if (typeof v === "string") draft[field] = v;
    }
    return draft;
  } catch {
    return null;
  }
}

function writeFinanceDraft(businessId: string, draft: FinanceDraft) {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(financeDraftKey(businessId), JSON.stringify(draft));
  } catch {
    // best-effort only -- storage unavailable/full must never block the form
  }
}

function clearFinanceDraft(businessId: string) {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.removeItem(financeDraftKey(businessId));
  } catch {
    // best-effort
  }
}

const DRAFT_DEBOUNCE_MS = 400;

export default function OwnerFinancePage() {
  const { activeBusinessId, needsBusinessRecovery, setActiveBusinessId, refreshBusinesses, loading: contextLoading } = useActiveBusiness();
  const [dashboardState, setDashboard] = useState<any | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [selected, setSelected] = useState<string | null>(null);
  // A-06: the dashboard is shown ONLY for the business it was loaded for. A response for another business (the previous selection,
  // or a failed load for the new one leaving the old payload in state) is never rendered, not even for one frame; until the
  // current business has loaded the page shows its loading state, and after a failed load the error with a retry.
  const dashboard = dashboardState && (!activeBusinessId || dashboardState.selectedBusinessId == null || dashboardState.selectedBusinessId === activeBusinessId) ? dashboardState : null;
  const awaitingDashboard = !!activeBusinessId && dashboard === null && !error && !contextLoading && !needsBusinessRecovery;
  const [showBusinessForm, setShowBusinessForm] = useState(false);
  const [showSnapshotForm, setShowSnapshotForm] = useState(false);
  // P0-E: the snapshot form's save error is scoped separately from the shared page-level `error`
  // above (used by the other four mutations on this page) so it can render next to the Save
  // button instead of at the top of the page, far from where the owner is looking.
  const [snapshotError, setSnapshotError] = useState<SnapshotFormError | null>(null);
  // Saved periods (current versions) and the one being updated. A period that already holds figures is UPDATED through the
  // governed amendment route — never re-added.
  const [periods, setPeriods] = useState<Array<Record<string, unknown>>>([]);
  const [editing, setEditing] = useState<{ id: string; initialDraft?: Record<string, string> } | null>(null);
  const [updateNotice, setUpdateNotice] = useState<{ message: string; diagnosisFailed: boolean } | null>(null);
  // UX-06 Wave B1: at most one action-editing inline form open at a time on this page (Section
  // Z/AA's frozen state shape). Page-local -- no global store, no context.
  const [editingAction, setEditingAction] = useState<{ actionId: string; mode: "complete" | "verify" } | null>(null);
  const draftDebounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // What the owner typed on the "add a period" form when it turned out the period already exists (carried into the update form).
  const carryOverRef = useRef<Record<string, string>>({});
  // UX-06 Wave B1: React state alone does not synchronously protect two rapid Save clicks within
  // the same tick (mirrors approveInFlightRef from UX-06A2) -- local to the completion/verification
  // mutation only, not a general concurrency framework.
  const actionMutationInFlightRef = useRef(false);
  // UX-04B: stale business-switch response guard, mirroring the loadGenerationRef pattern already
  // shipped for Home (owner/cockpit/page.tsx, UX-03). Without this, a slow response for a
  // previously-active business arriving after a switch could silently overwrite the newer
  // business's state and re-anchor the shared activeBusinessId back to the stale one -- see
  // UX-04A Section J item 1.
  const loadGenerationRef = useRef(0);
  // The canonical first-read gate (the SAME `canRunFirstDiagnosis` /api/owner/onboarding gives My
  // Business — one rule, never recomputed here). Null until resolved for the selected business.
  const [firstReadGate, setFirstReadGate] = useState<{ businessId: string; canRun: boolean } | null>(null);
  // UX-04B hostile-audit correction: the generation guard above closes the STALE-RESPONSE race
  // (an old load() resolving late), but a SECOND, distinct race survived it -- a business-scoped
  // MUTATION (addSnapshot/runDiagnosis/updateAction/verifyAction) started for business A can
  // still be in flight when the owner switches to B; if A's mutation succeeds afterward, its own
  // `await load(selected)` call starts AFTER B's load() and therefore receives a NEWER
  // generation than B's own in-flight/just-finished load, so the generation guard alone would
  // incorrectly let A's post-mutation reload win and re-anchor the shared business back to A.
  // This ref tracks which business is CURRENTLY intended (kept in sync with the canonical
  // ActiveBusinessContext, and updated synchronously the instant this page's own selector or
  // create-business flow changes it) so every mutation handler can check, right after its await
  // resolves, "is the business I ran this for still the one the owner is looking at?" before
  // touching any page state. It never substitutes for ActiveBusinessContext -- it only stops an
  // already-obsolete async continuation from acting on stale intent.
  const activeBusinessIdRef = useRef<string | null>(activeBusinessId);

  useEffect(() => {
    activeBusinessIdRef.current = activeBusinessId;
  }, [activeBusinessId]);

  // Wraps the canonical setActiveBusinessId so the intent ref updates synchronously in the same
  // tick as the owner's click, rather than waiting for the context's own state update to flow
  // back down as a prop -- see activeBusinessIdRef's doc comment above.
  const handleBusinessSelect = useCallback((businessId: string) => {
    activeBusinessIdRef.current = businessId;
    setActiveBusinessId(businessId);
  }, [setActiveBusinessId]);

  useEffect(() => {
    return () => {
      if (draftDebounceRef.current) clearTimeout(draftDebounceRef.current);
    };
  }, []);

  function handleSnapshotFormChange(e: React.FormEvent<HTMLFormElement>) {
    if (!selected) return;
    const form = e.currentTarget;
    if (draftDebounceRef.current) clearTimeout(draftDebounceRef.current);
    draftDebounceRef.current = setTimeout(() => {
      const fd = new FormData(form);
      const draft: FinanceDraft = {};
      for (const field of DRAFT_FIELDS) {
        const v = fd.get(field);
        if (typeof v === "string" && v !== "") draft[field] = v;
      }
      writeFinanceDraft(selected, draft);
    }, DRAFT_DEBOUNCE_MS);
  }

  const load = useCallback(async (businessId?: string | null) => {
    const generation = ++loadGenerationRef.current;
    setLoading(true);
    setError(null);
    try {
      const qs = businessId ? `?businessId=${businessId}` : "";
      const data = await api(`/api/owner/finance/dashboard${qs}`);
      // A newer load() has since started (the active business changed again while this request
      // was in flight) -- this response is stale and must never commit. See the loadGenerationRef
      // declaration above.
      if (loadGenerationRef.current !== generation) return;
      setDashboard(data);
      setSelected(data.selectedBusinessId);
      // Keep the shared active-business context in sync with whichever business this page
      // actually resolved to (e.g. the server's own first-run default), so the OTHER owner
      // pages the human tester found diverging (Customers, Operations, ...) land on the same
      // business rather than each independently re-deriving their own default.
      if (data.selectedBusinessId) setActiveBusinessId(data.selectedBusinessId);
    } catch (e) {
      // A stale failure (e.g. a slow request for a business the owner already switched away
      // from) must never clobber an already-successful, current render with an error screen.
      if (loadGenerationRef.current !== generation) return;
      // Governed classification, never the raw fetch/exception text -- see the P0-E pattern
      // already used by addSnapshot() below and by the cockpit page's load handler. A thrown
      // Error here can carry a server-side NotFoundError's raw `"<EntityType> not found: <uuid>"`
      // message (see infra/errors.ts), which must never reach the owner verbatim.
      setError(presentDomainError(e instanceof Error ? e : new Error("Failed to load"), "load"));
    } finally {
      // A stale request's completion must never toggle the loading flag for a request that's no
      // longer current -- it could otherwise dismiss the skeleton for a newer request still in
      // flight.
      if (loadGenerationRef.current === generation) setLoading(false);
    }
  }, [setActiveBusinessId]);

  // Wait for the shared context to resolve first so this page's initial fetch already carries
  // the owner's actual active business instead of fetching once with no businessId (letting the
  // server pick businesses[0]) and then re-fetching a moment later.
  useEffect(() => {
    if (contextLoading) return;
    // A pending business-recovery choice (see ActiveBusinessContext) must never be silently
    // resolved by letting the server pick its own default businessId — that would repeat the
    // exact bug this context exists to prevent. Wait for the owner to explicitly choose.
    if (needsBusinessRecovery) return;
    void load(activeBusinessId);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- re-run only when the shared context resolves or the owner explicitly switches business, not on every `load` identity change
  }, [contextLoading, activeBusinessId, needsBusinessRecovery]);

  useEffect(() => {
    if (!selected) return;
    const businessId = selected;
    let cancelled = false;
    api(`/api/owner/onboarding?businessId=${encodeURIComponent(businessId)}`)
      .then((d) => {
        // An unknown business or an unreadable gate falls back to the full existing Money view.
        if (!cancelled) setFirstReadGate({ businessId, canRun: d?.found === false ? true : d?.canRunFirstDiagnosis !== false });
      })
      .catch(() => {
        if (!cancelled) setFirstReadGate({ businessId, canRun: true });
      });
    return () => { cancelled = true; };
  }, [selected, dashboard]);

  // The saved periods for the selected business. Refreshed whenever the dashboard is (a save or an update reloads it).
  useEffect(() => {
    if (!selected) { setPeriods([]); return; }
    const businessId = selected;
    let cancelled = false;
    void listFinanceSnapshots(businessId)
      .then((rows) => { if (!cancelled) setPeriods(rows); })
      .catch(() => { if (!cancelled) setPeriods([]); });
    return () => { cancelled = true; };
  }, [selected, dashboard]);

  async function createBusiness(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    const fd = new FormData(e.currentTarget);
    try {
      // Finance reuses OwnerBusiness; create via the shared recovery businesses route.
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
      // Mark the newly created business as the intended active business synchronously (see
      // activeBusinessIdRef's doc comment) -- a successful creation intentionally switches to it.
      activeBusinessIdRef.current = created.id;
      setActiveBusinessId(created.id);
      await refreshBusinesses();
      // If the owner switched to a different business while refreshBusinesses() was still
      // pending, the newly-created business is no longer the intended one -- do not force it
      // back into view.
      if (activeBusinessIdRef.current !== created.id) return;
      await load(created.id);
    } catch (e) {
      // Governed classification -- see load()'s comment above.
      setError(presentDomainError(e instanceof Error ? e : new Error("Failed to create business"), "save"));
    } finally {
      setBusy(false);
    }
  }

  async function addSnapshot(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!selected) return;
    // Capture which business this save is FOR before the await -- the owner may switch business
    // while this request is in flight, and `selected` itself will have moved on by the time it
    // resolves. See activeBusinessIdRef's doc comment.
    const targetBusinessId = selected;
    setBusy(true);
    setSnapshotError(null);
    const fd = new FormData(e.currentTarget);
    const body: Record<string, unknown> = {
      periodStart: fd.get("periodStart"),
      periodEnd: fd.get("periodEnd"),
      currency: currentBusiness?.currency || fd.get("currency") || "INR",
    };
    const stated = fd.get("evidenceQuality");
    if (typeof stated === "string" && stated) body.evidenceQuality = stated;
    const model = fd.get("businessModel");
    if (model && typeof model === "string" && model.trim()) body.businessModel = model;
    for (const f of FINANCE_FIELDS) {
      const v = fd.get(f.name);
      if (v && typeof v === "string" && v.trim()) body[f.name] = parseFloat(v);
    }
    try {
      await api(`/api/owner/finance/businesses/${selected}/snapshots`, {
        method: "POST",
        body: JSON.stringify(body),
      });
      // Draft is cleared only now, on confirmed success -- never at submission start, so a
      // failed save leaves the draft (and the on-screen values) intact for retry. This cleanup is
      // specific to targetBusinessId and reflects a confirmed successful server save for THAT
      // business -- safe to do even if the owner has since switched away (see UX-04A/UX-04B: a
      // confirmed-successful save's own draft-clear is not cross-business contamination).
      if (draftDebounceRef.current) clearTimeout(draftDebounceRef.current);
      clearFinanceDraft(targetBusinessId);
      // Stale-mutation-intent guard: only close the form / reload if the owner is still looking
      // at the business this save was for. If they've switched to a different business, closing
      // THEIR form or reloading THIS one would be exactly the cross-business contamination this
      // guard exists to prevent -- see activeBusinessIdRef's doc comment.
      if (activeBusinessIdRef.current !== targetBusinessId) return;
      setShowSnapshotForm(false);
      await load(targetBusinessId);
    } catch (e) {
      // A stale failure for a business the owner has since switched away from must never render
      // on the business they're now looking at.
      if (activeBusinessIdRef.current !== targetBusinessId) return;
      // Server validation is correct and stays; this only words it for the owner (specific reason, per field, nothing technical).
      const presented = presentSnapshotFormError(e, "create");
      if (presented.kind === "PERIOD_EXISTS") {
        // The period already holds figures: offer to UPDATE it (governed amendment), carrying over what was typed.
        const day = (v: unknown) => String(v ?? "").slice(0, 10);
        const match = periods.find((r) => day(r.periodStart) === String(body.periodStart) && day(r.periodEnd) === String(body.periodEnd));
        const typed: Record<string, string> = {};
        for (const f of FINANCE_FIELDS) {
          const v = fd.get(f.name);
          if (typeof v === "string" && v.trim()) typed[f.name] = v.trim();
        }
        carryOverRef.current = typed;
        setSnapshotError({ ...presented, existingSnapshotId: presented.existingSnapshotId ?? (match ? String(match.id) : null) });
        return;
      }
      setSnapshotError(presented);
      if (presented.focusField) {
        const field = presented.focusField;
        setTimeout(() => document.getElementById(`snapshot-field-${field}`)?.focus(), 0);
      }
    } finally {
      setBusy(false);
    }
  }

  // The update form was opened on a version that has since been replaced: close it and show the latest figures.
  function reloadLatestFigures() {
    setEditing(null);
    void load(selected);
  }

  function openPeriodForUpdate(id: string, initialDraft?: Record<string, string>) {
    setUpdateNotice(null);
    setSnapshotError(null);
    setShowSnapshotForm(false);
    setEditing({ id, initialDraft });
  }

  // A saved correction: the earlier version is history, the new one is the current evidence. Reload, and — when the corrected
  // period is the one the current read rests on — work the read out again so Money, Home and Goals use the corrected figures.
  async function afterPeriodUpdated(result: { newSnapshotId: string; version: number }) {
    const targetBusinessId = selected;
    if (!targetBusinessId) return;
    setEditing(null);
    let notice: { message: string; diagnosisFailed: boolean } = {
      message: `Saved as a correction (update ${Math.max(1, result.version - 1)}). Your earlier figures are kept as history.`,
      diagnosisFailed: false,
    };
    try {
      const fresh = await api(`/api/owner/finance/dashboard?businessId=${encodeURIComponent(targetBusinessId)}`);
      const target = fresh?.diagnosisTargetSnapshot ?? fresh?.latestSnapshot;
      if (target?.id === result.newSnapshotId) {
        try {
          await api(`/api/owner/finance/businesses/${targetBusinessId}/diagnoses`, { method: "POST", body: JSON.stringify({ snapshotId: result.newSnapshotId }) });
          notice = { message: `${notice.message} OpsIQ has worked out your read again on the updated figures.`, diagnosisFailed: false };
        } catch (err) {
          // The diagnosis is limited to 10 an hour per business; say so rather than inviting a re-run that would be refused too.
          const limited = (err as { status?: number } | null)?.status === 429;
          notice = {
            message: limited
              ? `${notice.message} You've re-run the diagnosis several times in the last hour, so the new read has to wait a little — use “Re-run Finance diagnosis on corrected figures” above later.`
              : `${notice.message} The new read couldn't be worked out just now — use “Re-run Finance diagnosis on corrected figures” above.`,
            diagnosisFailed: true,
          };
        }
      } else {
        notice = { message: `${notice.message} This isn't the period your current read is based on, so the read is unchanged.`, diagnosisFailed: false };
      }
    } catch {
      notice = { message: `${notice.message} Reload the page to see the updated read.`, diagnosisFailed: false };
    }
    if (activeBusinessIdRef.current !== targetBusinessId) return;
    setUpdateNotice(notice);
    await load(targetBusinessId);
  }

  async function runDiagnosis() {
    const target = dashboard?.diagnosisTargetSnapshot ?? dashboard?.latestSnapshot;
    if (!selected || !target) return;
    // See addSnapshot's comment on why the target business is captured before the await.
    const targetBusinessId = selected;
    // The in-progress period's snapshot when there is one (diagnosed as provisional), else the current one.
    const snapshotId = target.id;
    setBusy(true);
    setError(null);
    try {
      await api(`/api/owner/finance/businesses/${selected}/diagnoses`, {
        method: "POST",
        body: JSON.stringify({ snapshotId }),
      });
      if (activeBusinessIdRef.current !== targetBusinessId) return;
      await load(targetBusinessId);
    } catch (e) {
      if (activeBusinessIdRef.current !== targetBusinessId) return;
      // Governed classification -- see load()'s comment above.
      setError(presentDomainError(e instanceof Error ? e : new Error("Failed to run diagnosis"), "action"));
    } finally {
      setBusy(false);
    }
  }

  async function updateAction(action: any, status: string) {
    // See addSnapshot's comment on why the target business is captured before the await.
    const targetBusinessId = selected;
    setBusy(true);
    setError(null);
    try {
      await api(`/api/owner/finance/actions/${action.id}`, {
        method: "PATCH",
        body: JSON.stringify({ status }),
      });
      if (activeBusinessIdRef.current !== targetBusinessId) return;
      await load(targetBusinessId);
    } catch (e) {
      if (activeBusinessIdRef.current !== targetBusinessId) return;
      // Governed classification -- see load()'s comment above.
      setError(presentDomainError(e instanceof Error ? e : new Error("Failed to update action"), "action"));
    } finally {
      setBusy(false);
    }
  }

  // UX-06 Wave B1 (Section X.2, K): replaces the two native-dialog calls previously inlined in
  // updateAction()'s "completed" branch. Same PATCH endpoint, method, and body shape -- only the
  // completionNotes/completionEvidence source changed from a native dialog to the inline form.
  async function completeAction(action: any, values: CompletionValues) {
    if (actionMutationInFlightRef.current) return;
    actionMutationInFlightRef.current = true;
    const targetBusinessId = selected;
    setBusy(true);
    setError(null);
    try {
      await api(`/api/owner/finance/actions/${action.id}`, {
        method: "PATCH",
        body: JSON.stringify({
          status: "completed",
          completionNotes: values.completionNotes,
          completionEvidence: values.completionEvidence,
        }),
      });
      if (activeBusinessIdRef.current !== targetBusinessId) { setEditingAction(null); return; }
      setEditingAction(null);
      await load(targetBusinessId);
    } catch (e) {
      if (activeBusinessIdRef.current !== targetBusinessId) return;
      // Governed classification -- see load()'s comment above. Failure must never clear the open
      // inline form (Section Z's frozen contract), so editingAction is left untouched here.
      setError(presentDomainError(e instanceof Error ? e : new Error("Failed to update action"), "action"));
    } finally {
      setBusy(false);
      actionMutationInFlightRef.current = false;
    }
  }

  // UX-06 Wave B1: replaces the three native-dialog calls previously inlined in verifyAction().
  // Same POST endpoint and body shape -- the inline form has already validated/typed the values
  // before this is called (Section K's frozen semantics: blank -> null, never 0/NaN/"").
  async function verifyActionSubmit(action: any, values: VerificationValues): Promise<string | null> {
    if (actionMutationInFlightRef.current) return null;
    actionMutationInFlightRef.current = true;
    const targetBusinessId = selected;
    setBusy(true);
    setError(null);
    try {
      await api(`/api/owner/finance/actions/${action.id}/verify`, {
        method: "POST",
        body: JSON.stringify({
          beforeValue: values.beforeValue,
          afterValue: values.afterValue,
          targetDirection: values.targetDirection,
        }),
      });
      if (activeBusinessIdRef.current !== targetBusinessId) { setEditingAction(null); return null; }
      setEditingAction(null);
      await load(targetBusinessId);
      return null;
    } catch (e) {
      if (activeBusinessIdRef.current !== targetBusinessId) return null;
      // Governed classification -- see load()'s comment above. Failure must never clear the open
      // inline form.
      const message = presentDomainError(e instanceof Error ? e : new Error("Failed to verify"), "action");
      setError(message);
      // Also returned so the open inline form shows it next to the fields.
      return message;
    } finally {
      setBusy(false);
      actionMutationInFlightRef.current = false;
    }
  }

  if (loading || awaitingDashboard) return <CardDashboardSkeleton label="Loading your money information" />;

  // The business LIST is workspace-level (not another business's data), so it survives a failed load and keeps the selector usable.
  const businesses: any[] = dashboardState?.businesses ?? [];
  const currentBusiness = businesses.find((b) => b.id === selected) || null;
  const cycle = dashboard?.latestCycle ?? null;
  const score = dashboard?.domainScore ?? null;
  const missing: string[] = dashboard?.missingCriticalData ?? [];
  // Read once per render for the currently-open form's initial mount -- see the `key={selected}`
  // on the snapshot <form> below, which remounts (and so re-reads this) whenever business
  // switches, so an in-progress draft never leaks across businesses.
  // Pre-first-read: no diagnosis exists yet AND the canonical gate says the first read is not possible.
  // Money then offers the shared quick path first; the full snapshot form stays reachable but secondary.
  const gateKnown = Boolean(selected && firstReadGate && firstReadGate.businessId === selected);
  const preFirstRead = gateKnown && !dashboard?.hasData && firstReadGate?.canRun === false;
  const snapshotDraft: FinanceDraft | null = selected && showSnapshotForm ? readFinanceDraft(selected) : null;
  const fieldProblems: Record<string, string> = snapshotError?.fieldMessages ?? {};

  return (
    <PageContainer>
      <div className="mb-6">
        <PageHeader
          title="Money"
          description="Diagnose money, find leaks, and act on the single highest-impact financial move — with verification."
          actions={<Button onClick={() => setShowBusinessForm((s) => !s)}>+ New business</Button>}
        />
      </div>

      {error && (
        <div
          role="alert"
          data-testid="finance-page-error"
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

      {/* dashboard is set only on a successful load() and is never reset to null on failure (see
          load()'s catch block above), so `dashboard === null` here means only "no successful
          response yet" -- distinct from a successful response confirming zero businesses. A
          failed initial load must never render "No businesses yet" next to the error banner
          above: that would present unverified emptiness as a fact. A failure AFTER a prior
          success leaves dashboard (and this whole section) exactly as it was -- unaffected. */}
      {dashboard === null ? (error ? (
        <div className="mb-6 flex flex-wrap items-end gap-3">
          {businesses.length > 0 && (
            <BusinessContextSelector businesses={businesses} selectedId={activeBusinessId} onChange={handleBusinessSelect} />
          )}
          <Button variant="outline" onClick={() => void load(activeBusinessId)}>Try again</Button>
        </div>
      ) : null) : businesses.length === 0 ? (
        <div className="border rounded-lg p-8 text-center text-muted-foreground">
          No businesses yet. Create your first business to begin a finance diagnosis.
        </div>
      ) : (
        <>
          <div className="mb-6 flex flex-wrap items-end gap-3">
            <BusinessContextSelector
              businesses={businesses}
              selectedId={selected}
              onChange={handleBusinessSelect}
            />
            {gateKnown && !preFirstRead && (
              <>
                <Button onClick={() => setShowSnapshotForm((s) => !s)} disabled={!selected}>
                  + Add financial snapshot
                </Button>
                <Button onClick={runDiagnosis} disabled={!selected || !(dashboard?.diagnosisTargetSnapshot ?? dashboard?.latestSnapshot) || busy} title={financeDiagnosisButtonTitle(dashboard)}>
                  {financeDiagnosisButtonLabel(dashboard)}
                </Button>
              </>
            )}
            {preFirstRead && (
              <Button onClick={() => setShowSnapshotForm((s) => !s)} disabled={!selected} data-testid="finance-full-detail-toggle">
                {showSnapshotForm ? "Hide full financial detail" : "Enter full financial detail instead"}
              </Button>
            )}
          </div>

          {updateNotice && (
            <div role="status" data-testid="finance-update-notice" className="mb-4 rounded-md border border-border bg-muted/40 p-3 text-sm text-foreground">
              {updateNotice.message}
            </div>
          )}
          {editing && (() => {
            const row = periods.find((r) => String(r.id) === editing.id);
            return row ? (
              <div className="mb-6">
                <FinancePeriodEditor
                  key={editing.id}
                  row={row}
                  currency={currentBusiness?.currency ?? String(row.currency ?? "")}
                  periodText={periodTextOf(row)}
                  initialDraft={editing.initialDraft}
                  onSaved={(r) => void afterPeriodUpdated(r)}
                  onCancel={() => setEditing(null)}
                  onStale={reloadLatestFigures}
                />
              </div>
            ) : null;
          })()}
          <ServiceEconomicsPanel businessId={currentBusiness?.id} currency={currentBusiness?.currency} />
          <div id="saved-periods">
            <FinanceRecordedPeriods
              rows={periods}
              currency={currentBusiness?.currency ?? ""}
              editingId={editing?.id ?? null}
              onEdit={(id) => openPeriodForUpdate(id)}
              disabled={busy}
            />
          </div>

          {preFirstRead && selected && (
            <div className="mb-6" data-testid="finance-quick-start">
              <QuickFinancialPicture
                requireEvidenceQuality
                key={selected}
                businessId={selected}
                currency={currentBusiness?.currency}
                omitMoneyLink
                onFirstRead={() => { void load(selected); }}
              />
            </div>
          )}

          {showSnapshotForm && (
            <form
              key={selected}
              onSubmit={addSnapshot}
              onChange={handleSnapshotFormChange}
              className="mb-6 border rounded-lg p-4 bg-card space-y-3"
            >
              <h2 className="font-semibold">
                Financial snapshot {currentBusiness ? `(${currentBusiness.currency})` : ""}
              </h2>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <Input id="snapshot-field-periodStart" name="periodStart" label="These numbers cover: from" hint="First day of the month or period you are entering." type="date" required defaultValue={snapshotDraft?.periodStart ?? ""} error={fieldProblems.periodStart} />
                <Input id="snapshot-field-periodEnd" name="periodEnd" label="These numbers cover: to" hint="Last day of that period." type="date" required defaultValue={snapshotDraft?.periodEnd ?? ""} error={fieldProblems.periodEnd} />
                <Select
                  name="evidenceQuality"
                  label="How reliable are these numbers?"
                  hint="From your records, a good estimate, or a rough guess. OpsIQ uses this to say how far to trust its read."
                  required
                  defaultValue=""
                  options={[
                    { value: "", label: "Choose one" },
                    ...EVIDENCE_QUALITIES.map((q) => ({ value: q, label: EVIDENCE_QUALITY_LABEL[q] })),
                  ]}
                />
                <Select
                  name="businessModel"
                  label="Business model (optional)"
                  hint="Optional — leave blank if unsure. OpsIQ will not guess it."
                  defaultValue={snapshotDraft?.businessModel ?? ""}
                  options={[
                    { value: "", label: "Skip — not sure" },
                    { value: "service", label: "Service" },
                    { value: "inventory", label: "Inventory / retail" },
                    { value: "hybrid", label: "Hybrid" },
                  ]}
                />
              </div>
              <div>
                <h3 className="text-sm font-semibold text-foreground">Start with your basic numbers</h3>
                <p className="mt-0.5 text-xs text-muted-foreground" data-testid="quick-financial-picture">
                  Quick financial picture: revenue, at least one cost (fixed or variable) and cash are enough for a first read. Estimates are fine — you can
                  refine them later. Everything below is optional; leaving it blank only limits how complete the analysis is.
                </p>
                <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2">
                  {QUICK_FIELD_NAMES.map((name) => {
                    const f = financeField(name);
                    return (
                      <Input
                        key={f.name}
                        id={`snapshot-field-${f.name}`}
                        name={f.name}
                        label={f.label}
                        type="number"
                        placeholder="—"
                        hint={f.hint}
                        defaultValue={snapshotDraft?.[f.name as DraftField] ?? ""}
                        error={fieldProblems[f.name]}
                      />
                    );
                  })}
                </div>
              </div>

              <Disclosure summary="Improve the analysis (optional)" defaultOpen={IMPROVE_GROUPS.some((g) => g.fieldNames.some((n) => n in fieldProblems))}>
                <p className="mb-3">
                  Adding these makes OpsIQ&rsquo;s read of your business more accurate. Leave
                  anything blank that doesn&rsquo;t apply — missing data is reported, never
                  invented.
                </p>
                <div className="flex flex-col gap-4">
                  {IMPROVE_GROUPS.map((group) => (
                    <div key={group.title}>
                      <p className="text-sm font-medium text-foreground">{group.title}</p>
                      <div className="mt-2 grid grid-cols-1 gap-3 sm:grid-cols-2">
                        {group.fieldNames.map((name) => {
                          const f = financeField(name);
                          return <Input key={f.name} id={`snapshot-field-${f.name}`} name={f.name} label={f.label} type="number" placeholder="—" hint={f.hint} error={fieldProblems[f.name]} />;
                        })}
                      </div>
                    </div>
                  ))}
                </div>
              </Disclosure>

              <Disclosure summary="Advanced detail (optional)" defaultOpen={ADVANCED_FIELD_NAMES.some((n) => n in fieldProblems)}>
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  {ADVANCED_FIELD_NAMES.map((name) => {
                    const f = financeField(name);
                    return <Input key={f.name} id={`snapshot-field-${f.name}`} name={f.name} label={f.label} type="number" placeholder="—" hint={f.hint} error={fieldProblems[f.name]} />;
                  })}
                </div>
              </Disclosure>

              {snapshotError && (
                <div
                  role="alert"
                  data-testid="snapshot-save-error"
                  className="rounded-md border border-destructive/20 bg-destructive/5 p-3 text-sm text-[var(--destructive-text)]"
                >
                  <p>{snapshotError.message}</p>
                  {snapshotError.kind === "PERIOD_EXISTS" && !(snapshotError.existingSnapshotId && periods.some((r) => String(r.id) === snapshotError.existingSnapshotId)) && (
                    <p className="mt-2" data-testid="snapshot-reload-to-update">Reload this page, then use “Update this period” under Your saved periods.</p>
                  )}
                  {snapshotError.kind === "PERIOD_EXISTS" && snapshotError.existingSnapshotId && periods.some((r) => String(r.id) === snapshotError.existingSnapshotId) && (
                    <Button
                      type="button"
                      className="mt-2"
                      data-testid="snapshot-update-existing-period"
                      onClick={() => openPeriodForUpdate(snapshotError.existingSnapshotId as string, carryOverRef.current)}
                    >
                      Update that period with what I typed
                    </Button>
                  )}
                </div>
              )}
              <Button type="submit" disabled={busy}>{busy ? "Saving…" : "Save snapshot"}</Button>
            </form>
          )}

          <InProgressPeriodNotice periodState={dashboard?.latestSnapshotPeriodState} periodEnd={dashboard?.diagnosisTargetSnapshot?.periodEnd} hasCompletedReading={Boolean(dashboard?.hasData)} diagnosis={dashboard?.latestSnapshotDiagnosis ?? null} provisionalSafetyImplemented />
          <DomainMainTargetContext domain="finance" businessId={dashboard?.selectedBusinessId} revision={dashboard} />

          {preFirstRead ? null : !dashboard?.hasData ? (
            <DiagnosisEmptyState
              domainLabel="financial"
              hasSnapshot={Boolean(dashboard?.diagnosisTargetSnapshot ?? dashboard?.latestSnapshot)}
              inProgressDiagnosis={dashboard?.diagnosisTargetReason === "provisional" && dashboard?.latestSnapshotDiagnosis?.current ? dashboard.latestSnapshotDiagnosis : null}
              snapshotLabel="financial snapshot"
              diagnosisLabel={financeDiagnosisButtonLabel(dashboard)}
            />
          ) : (
            <FinanceCycleView
              cycle={cycle}
              score={score}
              profit={dashboard.profitPosition ?? null}
              missing={missing}
              recommended={dashboard.recommendedNextAction}
              businessId={dashboard.selectedBusinessId}
              history={dashboard.cycleHistory}
              busy={busy}
              editingAction={editingAction}
              onEditingActionChange={setEditingAction}
              onUpdateAction={updateAction}
              onCompleteAction={completeAction}
              onVerifyAction={verifyActionSubmit}
            />
          )}
        </>
      )}
    </PageContainer>
  );
}

function FinanceCycleView({
  cycle,
  score,
  profit,
  missing,
  recommended,
  businessId,
  history,
  busy,
  editingAction,
  onEditingActionChange,
  onUpdateAction,
  onCompleteAction,
  onVerifyAction,
}: {
  cycle: any;
  score: any;
  profit: ProfitPosition | null;
  missing: string[];
  recommended: any;
  businessId: string | null;
  history: any[];
  busy: boolean;
  editingAction: { actionId: string; mode: "complete" | "verify" } | null;
  onEditingActionChange: (v: { actionId: string; mode: "complete" | "verify" } | null) => void;
  onUpdateAction: (a: any, s: string) => void;
  onCompleteAction: (a: any, values: CompletionValues) => void;
  onVerifyAction: (a: any, values: VerificationValues) => Promise<string | null>;
}) {
  // The diagnosis rests on ONE evidence period (the snapshot it ran on); say which, never leave it implicit.
  const diagnosedPeriod: string | null = cycle?.snapshot?.periodStart && cycle?.snapshot?.periodEnd
    ? periodLabel({ start: String(cycle.snapshot.periodStart), end: String(cycle.snapshot.periodEnd) })
    : null;
  // Whether the three scores may be shown as scores is decided by the server (UNKNOWN is never healthy / zero-risk);
  // an older payload without it falls back to the same spine rule from the confidence + critical gaps it does carry.
  const scoreAvailability: ScoreAvailability = score?.scoreAvailability ?? assessScoreAvailability({
    dataConfidenceScore: score?.dataConfidenceScore ?? cycle?.dataConfidenceScore ?? 0,
    missingCritical: missing,
  });
  const scorePresentation = {
    availability: scoreAvailability,
    ...presentScores(
      {
        health: Number(score?.healthScore ?? cycle?.overallHealthScore ?? 0),
        risk: Number(score?.riskScore ?? cycle?.survivalRiskScore ?? 0),
        opportunity: Number(score?.opportunityScore ?? cycle?.growthOpportunityScore ?? 0),
      },
      scoreAvailability,
    ),
  };
  // Keyed by action id, one entry per row, so Cancel can return focus to the exact trigger that
  // opened its form (confirmed production accessibility finding) -- never a different row's
  // trigger, even with multiple actions open/closed in sequence.
  const completeTriggerRefs = useRef<Record<string, HTMLButtonElement | null>>({});
  const verifyTriggerRefs = useRef<Record<string, HTMLButtonElement | null>>({});
  return (
    <div className="flex flex-col gap-5">
      {/* Answer first — presentation over data this cycle already returned (survival state, the
          existing recommendedNextAction and its evidenceRationale, data confidence, missing
          inputs). No new ranking or generated explanation: a section with no real backing data is
          omitted rather than filled. Scores stay below as supporting detail. */}
      <section data-testid="finance-answer-first" className="rounded-lg border-2 border-primary/30 bg-primary/5 p-4 space-y-3">
        <div>
          <div className="text-xs font-semibold uppercase tracking-[0.08em] text-muted-foreground">What needs attention</div>
          <p className="mt-1 text-sm text-foreground">
            Your financial position reads <strong>{SURVIVAL_LABEL[score?.survivalState ?? cycle.survivalState] ?? "unclear"}</strong>
            {cycle.findings.length > 0
              ? `, with ${cycle.findings.length} ${cycle.findings.length === 1 ? "finding" : "findings"} below. Each shows the measured number it is based on.`
              : ". OpsIQ found nothing that needs attention from the numbers you entered."}
          </p>
        </div>
        {recommended?.evidenceRationale && (
          <div>
            <div className="text-xs font-semibold uppercase tracking-[0.08em] text-muted-foreground">Why this matters</div>
            <p className="mt-1 text-sm text-foreground">{humanizeEvidenceLine(String(recommended.evidenceRationale))}</p>
          </div>
        )}
        {recommended && (
          <div>
            <div className="text-xs font-semibold uppercase tracking-[0.08em] text-muted-foreground">What to do first</div>
            <p className="mt-1 text-sm font-medium text-foreground">{recommended.title}</p>
            <BankBalanceEntryLink code={recommended.recommendationCode ?? recommended.findingCode} className="mt-1" />
          </div>
        )}
        {recommended && (recommended.description || recommended.expectedTimeframeDays > 0 || recommended.verificationMethod) && (
          // Existing recommendation fields only (description, expectedTimeframeDays, verificationMethod):
          // nothing is computed or invented, and a field the recommendation does not carry is omitted.
          <div data-testid="finance-how-to-fix">
            <div className="text-xs font-semibold uppercase tracking-[0.08em] text-muted-foreground">How to start fixing this</div>
            <ol className="mt-1 space-y-2 text-sm text-foreground">
              {[
                recommended.description && { label: "Do this", text: humanizeEvidenceLine(presentBankBalanceActionText(recommended.recommendationCode ?? recommended.findingCode, String(recommended.description))) },
                recommended.expectedTimeframeDays > 0 && { label: "Do it within", text: `Try to do this within ${recommended.expectedTimeframeDays} days.` },
                recommended.verificationMethod && { label: "How to check", text: humanizeEvidenceLine(String(recommended.verificationMethod)) },
              ]
                .filter((x): x is { label: string; text: string } => Boolean(x))
                .map((x, n) => (
                  <li key={x.label}><span className="font-medium">{n + 1}. {x.label}</span><p className="text-muted-foreground">{x.text}</p></li>
                ))}
            </ol>
          </div>
        )}
        <div>
          <div className="text-xs font-semibold uppercase tracking-[0.08em] text-muted-foreground">How complete your information is</div>
          <p className="mt-1 text-sm text-foreground" data-testid="finance-data-completeness">
            {ownerConceptScorePhrase("DATA_COMPLETENESS", Math.round(score?.dataConfidenceScore ?? cycle.dataConfidenceScore ?? 0))} — this reading rests on{" "}
            {Math.round(score?.dataConfidenceScore ?? cycle.dataConfidenceScore ?? 0)}% of the information OpsIQ looks for. {OWNER_CONFIDENCE_CONCEPT.DATA_COMPLETENESS.measures}
          </p>
        </div>
        {missing.length > 0 && (
          <div>
            <div className="text-xs font-semibold uppercase tracking-[0.08em] text-muted-foreground">What is still missing{diagnosedPeriod ? ` for ${diagnosedPeriod}` : ""}</div>
            <p className="mt-1 text-sm text-foreground">
              OpsIQ can assess what you entered{diagnosedPeriod ? ` for ${diagnosedPeriod}` : ""}. These would make the diagnosis more complete:{" "}
              {ownerMissingItems(missing).join(", ")}.
            </p>
          </div>
        )}
      </section>
      {diagnosedPeriod && (
        <p className="text-sm text-foreground" data-testid="finance-period-scope">
          This reading is based on your <strong>{diagnosedPeriod}</strong> figures only. Figures you entered for other periods are kept on record but are not combined into it.
        </p>
      )}
      <div className="border-l-2 pl-5 py-1" style={{ borderColor: "var(--accent-ink)" }}>
        <div className="flex flex-wrap items-baseline gap-2.5">
          <span className="text-xs font-semibold uppercase tracking-[0.08em]" style={{ color: "var(--accent-ink)" }}>
            Financial position · cycle #{cycle.sequenceNumber}
          </span>
          <Badge variant={SURVIVAL_VARIANT[score?.survivalState ?? cycle.survivalState] || "muted-accessible"}>
            {SURVIVAL_LABEL[score?.survivalState ?? cycle.survivalState] ?? (score?.survivalState ?? cycle.survivalState)}
          </Badge>
        </div>
        <div className="mt-3 flex flex-wrap gap-x-8 gap-y-3" data-testid="finance-scores" data-score-availability={scorePresentation.availability}>
          {scorePresentation.scores.map((s) => (
            <div key={s.kind}>
              <div className="font-display text-[2rem] font-semibold leading-none tabular-nums tracking-tight text-foreground" data-testid={`finance-score-${s.kind}`}>
                {s.value}
              </div>
              <div className="mt-1 text-xs text-muted-foreground">{s.label}</div>
            </div>
          ))}
        </div>
        {profit && (
          <div className="mt-3 text-sm text-foreground" data-testid="finance-profit-position" data-profit-status={profit.status}>
            <span className="font-medium">Profit and margin: </span>
            {profit.status === "KNOWN" ? (
              <span>{profit.headline}{profit.marginText ? ` · ${profit.marginText}` : ""}</span>
            ) : (
              <span className="text-muted-foreground">{profit.reason}</span>
            )}
          </div>
        )}
        {scorePresentation.note && (
          <p className="mt-2 text-sm text-foreground" data-testid="finance-score-availability-note">{scorePresentation.note}</p>
        )}
        <p className="mt-3 text-sm text-muted-foreground" data-testid="finance-score-explainer">
          The status badge reflects the most serious single warning sign (such as thin margin or low cash). The scores blend many
          signals, so a low risk score does not mean the status is safe. Act on the findings below, not on one number.
        </p>
        <p className="mt-3 text-sm text-muted-foreground">
          {ownerConceptScorePhrase("DATA_COMPLETENESS", Math.round(score?.dataConfidenceScore ?? cycle.dataConfidenceScore))} — how much of this reading rests on real, supplied numbers. Each finding below carries its own, separate strength rating.
        </p>
      </div>

      {(score?.dataConfidenceScore ?? cycle.dataConfidenceScore) < 30 && (
        // Consistent with the canonical decision (shared reconciler): when Finance owns the main target or
        // a supporting step, the issue needs attention now and only the score is provisional.
        <DomainDataGapNotice
          revision={cycle}
          domain="finance"
          domainLabel="Finance"
          businessId={businessId}
          missing={ownerMissingItems(missing)}
          fallback={`⚠ Data completeness is critically low (${Math.round(score?.dataConfidenceScore ?? cycle.dataConfidenceScore)}/100). These results are not yet reliable; confirm them with the missing critical information below before relying on them.`}
        />
      )}

      {missing.length > 0 && (
        <div className="rounded-md border border-warning/30 bg-warning/5 p-3 text-sm">
          <strong>Missing critical data:</strong> {ownerMissingItems(missing).join(", ")} — what you entered can still be assessed; adding these makes the diagnosis more complete.
        </div>
      )}

      {recommended && (
        <div className="border-t border-border pt-4">
          <div className="text-xs font-semibold uppercase tracking-[0.08em] text-muted-foreground">Next step within Finance (local to this area — your overall main target is on Home)</div>
          <p className="mt-1 text-xs text-muted-foreground">The step, and why, are summarized at the top of this diagnosis.</p>
          {Array.isArray(recommended.evidence) && recommended.evidence.length > 0 && (
            <p className="text-xs text-muted-foreground">Based on: {recommended.evidence.join(" · ")}</p>
          )}
          {recommended.localStepSource === "domain_action" && (
            <p className="text-xs text-muted-foreground">
              priority {Math.round(recommended.priorityScore)} · impact {Math.round(recommended.expectedImpactScore)} · effort {Math.round(recommended.effortScore)}{recommended.verificationMetric ? ` · verify via ${humanizeMetricKey(recommended.verificationMetric)}` : ""}
            </p>
          )}
        </div>
      )}

      {/*
        Findings — the signature "what OpsIQ found" experience, now the shared FindingCard
        component (src/components/owner/FindingCard.tsx) instead of one-off JSX -- Operations
        renders the exact same card for its own findings, since OwnerOperationsFinding has the
        identical shape. "What changed" / "why this action" / "other options" from the full
        8-section spec are not shown per finding: this cycle-level view has no per-finding
        change-history or alternative-action data to draw on honestly (cycle #1 has no prior cycle
        to diff against here, and actions aren't linked back to the finding that raised them) --
        real limitations, not a design choice, so nothing is invented to fill those sections.
      */}
      <MandatoryVerificationControl />

      <section className="border-t border-border pt-4">
        <h2 className="font-display text-[1.1rem] font-semibold text-foreground mb-4">Findings ({cycle.findings.length})</h2>
        {cycle.findings.length === 0 && <p className="text-sm text-muted-foreground">No findings generated — this may indicate missing input data rather than a healthy business. Check data confidence above.</p>}
        <div className="flex flex-col gap-6">
          {cycle.findings.map((f: any) => (
            <FindingCard key={f.id} finding={f} />
          ))}
        </div>
      </section>

      <section className="border-t border-border pt-4">
        <h2 className="font-display text-[1.1rem] font-semibold text-foreground mb-3">Finance recommendations ({cycle.actions.length})</h2>
        <p className="text-xs text-muted-foreground mb-3" data-testid="finance-recommendations-note">
          These are Finance recommendations. Execution progress for governed work is tracked on Home.
        </p>
        <div className="space-y-3">
          {cycle.actions.map((a: any) => {
            const latestVerification = a.verifications?.[0];
            const isCompleteOpen = Boolean(editingAction && editingAction.actionId === a.id && editingAction.mode === "complete");
            const isVerifyOpen = Boolean(editingAction && editingAction.actionId === a.id && editingAction.mode === "verify");
            const completeFormId = `finance-complete-form-${a.id}`;
            const verifyFormId = `finance-verify-form-${a.id}`;
            return (
              <div key={a.id} className="border-b border-border pb-3 last:border-0 last:pb-0">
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
                  <Badge variant="muted-accessible">Recommendation status: <span>{ACTION_STATUS_LABEL[a.status] ?? a.status}</span></Badge>
                </div>
                {financeActionDecisionNote(a.ownerDecisionState, a.status) && (
                  <p className="text-xs text-foreground mt-1" data-testid="finance-action-decision-note">{financeActionDecisionNote(a.ownerDecisionState, a.status)}</p>
                )}
                <p className="text-xs text-muted-foreground mt-1">{presentBankBalanceActionText(a.recommendationCode ?? a.findingCode, a.description)}</p>
                <p className="text-xs text-muted-foreground">
                  Verify <strong>{humanizeMetricKey(a.verificationMetric)}</strong> — {humanizeEvidenceLine(a.verificationMethod ?? "")}
                </p>
                {a.status !== "completed" && a.status !== "cancelled" && <ActionExposureControl kind="finance" actionId={a.id} disabled={busy} />}
                <div className="flex gap-2 mt-2 flex-wrap">
                  {a.status === "proposed" && <Button onClick={() => onUpdateAction(a, "assigned")} disabled={busy}>Assign</Button>}
                  {a.status === "assigned" && <Button onClick={() => onUpdateAction(a, "in_progress")} disabled={busy}>Start</Button>}
                  {a.status === "in_progress" && (
                    <Button
                      ref={(el) => { completeTriggerRefs.current[a.id] = el; }}
                      aria-expanded={isCompleteOpen}
                      aria-controls={isCompleteOpen ? completeFormId : undefined}
                      onClick={() => onEditingActionChange({ actionId: a.id, mode: "complete" })}
                      disabled={busy}
                    >
                      Complete
                    </Button>
                  )}
                  {a.status === "in_progress" && <Button onClick={() => onUpdateAction(a, "blocked")} disabled={busy}>Block</Button>}
                  {canRecordOutcome(a.status) && (
                  <Button
                    ref={(el) => { verifyTriggerRefs.current[a.id] = el; }}
                    aria-expanded={isVerifyOpen}
                    aria-controls={isVerifyOpen ? verifyFormId : undefined}
                    onClick={() => onEditingActionChange({ actionId: a.id, mode: "verify" })}
                    disabled={busy}
                  >
                    Verify outcome
                  </Button>
                  )}
                </div>
                {latestVerification && (
                  <div className="mt-2 text-xs">
                    <Badge variant={VERIFY_VARIANT[latestVerification.status] || "muted-accessible"}>
                      {VERIFY_LABEL[latestVerification.status] ?? latestVerification.status}
                    </Badge>{" "}
                    <Badge variant={classifyVerificationIndependence(latestVerification.independence).independent ? "success-accessible" : "warning-accessible"}>
                      {classifyVerificationIndependence(latestVerification.independence).label}
                    </Badge>{" "}
                    <VerificationEvidenceText verification={latestVerification} />
                  </div>
                )}
                {isCompleteOpen && (
                  <CompletionActionForm
                    formId={completeFormId}
                    busy={busy}
                    onCancel={() => {
                      onEditingActionChange(null);
                      // Return focus to the exact button that opened this row's form -- a no-op
                      // if it no longer exists (e.g. the row itself is gone after a reload).
                      completeTriggerRefs.current[a.id]?.focus();
                    }}
                    onSave={(values) => onCompleteAction(a, values)}
                  />
                )}
                {isVerifyOpen && (
                  <VerificationActionForm
                    formId={verifyFormId}
                    busy={busy}
                    defaultDirection={getVerificationDirection(a.verificationMetric, a.findingCode)}
                    metricLabel={humanizeMetricKey(a.verificationMetric)}
                    measuredBaseline={a.measuredBaseline ?? null}
                    onCancel={() => {
                      onEditingActionChange(null);
                      verifyTriggerRefs.current[a.id]?.focus();
                    }}
                    onSave={(values) => onVerifyAction(a, values)}
                  />
                )}
              </div>
            );
          })}
        </div>
      </section>

      <section className="border-t border-border pt-4">
        <h2 className="font-display text-[1.1rem] font-semibold text-foreground mb-3">Diagnosis history</h2>
        <div className="space-y-1 text-sm">
          {history.map((c: any) => (
            <div key={c.id} className="flex justify-between border-b border-border py-1.5 last:border-0">
              <span>Cycle #{c.sequenceNumber} — {formatHumanDate(c.createdAt)}</span>
              <span className="text-muted-foreground">
                {SURVIVAL_LABEL[c.survivalState] ?? c.survivalState} · {c.findingCount} findings · {c.actionCount} actions
              </span>
            </div>
          ))}
        </div>
      </section>
    </div>
  );
}
