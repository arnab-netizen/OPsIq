"use client";

import { useState } from "react";
import { Badge, Button, Input, Select, CardDashboardSkeleton, PageHeader, PageContainer } from "@/ui/primitives";
import { useActiveBusiness } from "@/context/active-business-context";
import { withBusinessScopeReset } from "@/lib/business-scope/with-business-scope-reset";
import { useBusinessScopedData, businessScopeKey } from "@/lib/business-scope/use-business-scoped-data";

/* eslint-disable @typescript-eslint/no-explicit-any -- dynamic dashboard payloads are untyped */

// Candidates are never created from this page. SEC-005 requires four
// deterministic records (owner decision, action taken, elapsed outcome
// window, human approval) that only a real domain flow can supply --
// see src/services/owner-finance/learning-bridge.service.ts for the one
// existing producer. This page is oversight only: inspect, review,
// promote/reject, and (for already-promoted candidates) roll back.
const ELIGIBLE_FOR_PROMOTION = new Set([
  "LEARNING_ELIGIBLE_VERIFIED_OUTCOME",
  "LEARNING_ELIGIBLE_HUMAN_REVIEWED",
]);

// Verified against ControlledLearningEligibilityStatus (src/domain/owner-mode/controlled-learning.ts,
// "Eligibility Status (12 classes)") -- previously rendered as the raw 30+-char token.
const ELIGIBILITY_LABEL: Record<string, string> = {
  LEARNING_ELIGIBLE_VERIFIED_OUTCOME: "Eligible — verified outcome",
  LEARNING_ELIGIBLE_HUMAN_REVIEWED: "Eligible — human reviewed",
  LEARNING_INELIGIBLE_UNVERIFIED: "Ineligible — unverified",
  LEARNING_INELIGIBLE_SYNTHETIC: "Ineligible — synthetic evidence",
  LEARNING_INELIGIBLE_AI_GENERATED: "Ineligible — AI-generated evidence",
  LEARNING_INELIGIBLE_CROSS_TENANT: "Ineligible — cross-tenant",
  LEARNING_INELIGIBLE_NO_OWNER_DECISION: "Ineligible — no owner decision",
  LEARNING_INELIGIBLE_NO_ACTION_TAKEN: "Ineligible — no action taken",
  LEARNING_INELIGIBLE_NO_OUTCOME_WINDOW: "Ineligible — no outcome window",
  LEARNING_INELIGIBLE_CONFLICTING_EVIDENCE: "Ineligible — conflicting evidence",
  LEARNING_INELIGIBLE_SAFETY_RELATED: "Ineligible — safety related",
  LEARNING_INELIGIBLE_PUBLIC_SOURCE_UNVERIFIED: "Ineligible — public source unverified",
};

const SOURCE_LABELS = [
  { value: "HUMAN_VERIFIED_CANDIDATE", label: "Human verified" },
  { value: "REAL_SOURCE_BACKED_CANDIDATE", label: "Real source backed" },
  { value: "SYNTHETIC_ONLY_CANDIDATE", label: "Synthetic only" },
];
const SOURCE_LABEL_MAP: Record<string, string> = Object.fromEntries(
  SOURCE_LABELS.map((s) => [s.value, s.label])
);

const REVIEW_DECISIONS = [
  { value: "APPROVED", label: "Approved" },
  { value: "REJECTED", label: "Rejected" },
  { value: "DEFERRED", label: "Deferred" },
];
const REVIEW_DECISION_LABEL: Record<string, string> = Object.fromEntries(
  REVIEW_DECISIONS.map((d) => [d.value, d.label])
);

const ROLLBACK_CODES = [
  { value: "REGRESSION_DETECTED", label: "Regression detected" },
  { value: "HARM_DETECTED", label: "Harm detected" },
  { value: "MANUAL_OVERRIDE", label: "Manual override" },
  { value: "POLICY_VIOLATION", label: "Policy violation" },
];
const ROLLBACK_CODE_LABEL: Record<string, string> = Object.fromEntries(
  ROLLBACK_CODES.map((c) => [c.value, c.label])
);

const INDEPENDENCE_LABEL: Record<string, string> = {
  INDEPENDENT: "Independent review",
  SELF: "Self-review (same person who submitted it, not independent)",
  UNKNOWN: "Reviewer independence not recorded",
};

async function api(path: string, init?: RequestInit) {
  const res = await fetch(path, {
    ...init,
    headers: { "Content-Type": "application/json", ...(init?.headers || {}) },
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data?.error?.message || data?.error || `Request failed (${res.status})`);
  return data;
}

function OwnerLearningGovernancePage() {
  const { businesses, activeBusinessId } = useActiveBusiness();
  // Owners act on business names, never internal ids. A candidate whose business is not in the owner's
  // active list (archived, or another location they cannot switch to) gets a plain label, not its id.
  const businessLabel = (businessId: string): string =>
    businesses.find((b) => b.id === businessId)?.name ?? "Another business";
  // Default: the selected business only. "All my businesses" is an explicit choice for this visit; switching
  // business remounts the page (withBusinessScopeReset), which returns it to the selected-business default.
  const [showAll, setShowAll] = useState(false);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [mutationError, setMutationError] = useState<{ key: string | null; message: string } | null>(null);
  const [expanded, setExpanded] = useState<string | null>(null);
  const [reviewsByCandidate, setReviewsByCandidate] = useState<Record<string, any[]>>({});
  const [rollbacksByCandidate, setRollbacksByCandidate] = useState<Record<string, any[]>>({});
  const [promoteFormFor, setPromoteFormFor] = useState<string | null>(null);
  const [reviewFormFor, setReviewFormFor] = useState<string | null>(null);
  const [rollbackFormFor, setRollbackFormFor] = useState<string | null>(null);

  // The viewing scope is the selected business, or (explicit choice) all of the owner's businesses. Candidates come ONLY
  // from the shared scoped-data mechanism: a record or control of any other scope is never rendered, while another
  // scope's request is pending, after it fails, or when a superseded response arrives late.
  const noBusinessSelected = !showAll && !activeBusinessId;
  const scope = { businessId: showAll ? (activeBusinessId ?? "all-businesses") : activeBusinessId, query: showAll ? "all" : "selected" };
  const scopeKey = businessScopeKey(scope);
  const scoped = useBusinessScopedData<any[]>(scope, (signal, sc) => {
    const qs = sc.query === "all" ? "" : `?businessId=${encodeURIComponent(sc.businessId ?? "")}`;
    return api(`/api/owner/learning-candidates${qs}`, { signal });
  });
  const candidates: any[] = scoped.status === "ready" && scoped.data ? scoped.data : [];
  const loading = scoped.status === "loading";
  const loadError = scoped.status === "error" ? (scoped.error instanceof Error ? scoped.error.message : "Learning information could not load.") : null;

  // A write belongs to the scope it started in. Its busy flag and error are shown only while that scope is still the
  // one on screen; its success refreshes the CURRENT scope (never the data of the scope it started in).
  const busy = busyKey !== null && busyKey === scopeKey;
  const error = loadError ?? (mutationError && mutationError.key === scopeKey ? mutationError.message : null);
  function beginWrite(): string | null {
    setBusyKey(scopeKey);
    setMutationError(null);
    return scopeKey;
  }
  function failWrite(key: string | null, message: string) {
    setMutationError({ key, message });
  }
  function endWrite(key: string | null) {
    setBusyKey((current) => (current === key ? null : current));
  }
  const loadCandidates = async () => { scoped.reload(); };

  async function toggleExpand(candidateId: string) {
    if (expanded === candidateId) {
      setExpanded(null);
      return;
    }
    setExpanded(candidateId);
    const k = beginWrite();
    try {
      const [reviews, rollbacks] = await Promise.all([
        api(`/api/owner/learning-reviews?candidateId=${candidateId}`),
        api(`/api/owner/learning-rollback-events?candidateId=${candidateId}`),
      ]);
      setReviewsByCandidate((m) => ({ ...m, [candidateId]: reviews }));
      setRollbacksByCandidate((m) => ({ ...m, [candidateId]: rollbacks }));
    } catch (e) {
      failWrite(k, e instanceof Error ? e.message : "Failed to load candidate detail");
    } finally {
      endWrite(k);
    }
  }

  async function promote(e: React.FormEvent<HTMLFormElement>, candidateId: string) {
    e.preventDefault();
    const k = beginWrite();
    const fd = new FormData(e.currentTarget);
    try {
      await api(`/api/owner/learning-candidates/${candidateId}/promote`, {
        method: "POST",
        body: JSON.stringify({ sourceLabel: fd.get("sourceLabel") }),
      });
      setPromoteFormFor(null);
      await loadCandidates();
    } catch (e) {
      failWrite(k, e instanceof Error ? e.message : "Failed to promote candidate");
    } finally {
      endWrite(k);
    }
  }

  async function reject(candidateId: string) {
    const k = beginWrite();
    try {
      const reason = window.prompt("Rejection reason:");
      if (!reason) {
        endWrite(k);
        return;
      }
      await api(`/api/owner/learning-candidates/${candidateId}/reject`, {
        method: "POST",
        body: JSON.stringify({ reason }),
      });
      await loadCandidates();
    } catch (e) {
      failWrite(k, e instanceof Error ? e.message : "Failed to reject candidate");
    } finally {
      endWrite(k);
    }
  }

  async function submitReview(e: React.FormEvent<HTMLFormElement>, candidateId: string) {
    e.preventDefault();
    const k = beginWrite();
    const fd = new FormData(e.currentTarget);
    try {
      await api("/api/owner/learning-reviews", {
        method: "POST",
        body: JSON.stringify({
          candidateId,
          decision: fd.get("decision"),
          reviewNotes: fd.get("reviewNotes") || "",
        }),
      });
      setReviewFormFor(null);
      const reviews = await api(`/api/owner/learning-reviews?candidateId=${candidateId}`);
      setReviewsByCandidate((m) => ({ ...m, [candidateId]: reviews }));
    } catch (e) {
      failWrite(k, e instanceof Error ? e.message : "Failed to submit review");
    } finally {
      endWrite(k);
    }
  }

  async function submitRollback(e: React.FormEvent<HTMLFormElement>, candidateId: string) {
    e.preventDefault();
    const k = beginWrite();
    const fd = new FormData(e.currentTarget);
    try {
      await api("/api/owner/learning-rollback-events", {
        method: "POST",
        body: JSON.stringify({
          candidateId,
          rollbackReason: fd.get("rollbackReason"),
          rollbackCode: fd.get("rollbackCode"),
        }),
      });
      setRollbackFormFor(null);
      const rollbacks = await api(`/api/owner/learning-rollback-events?candidateId=${candidateId}`);
      setRollbacksByCandidate((m) => ({ ...m, [candidateId]: rollbacks }));
    } catch (e) {
      failWrite(k, e instanceof Error ? e.message : "Failed to record rollback");
    } finally {
      endWrite(k);
    }
  }

  return (
    <PageContainer>
      <div className="mb-6">
        <PageHeader
          title="Learning Governance"
          description="Review evidence, promote or reject controlled learning candidates, and roll back a promoted learning if it turns out harmful. Candidates are produced by real domain verification flows (e.g. Finance's closed loop) -- this page never creates one."
        />
      </div>

      <div className="mb-4 flex items-center gap-3 text-sm" data-testid="learning-scope">
        <span>
          {showAll ? "Showing learning for all your businesses." : `Showing learning for ${businesses.find((b) => b.id === activeBusinessId)?.name ?? "your selected business"}.`}
        </span>
        <Button type="button" variant="secondary" onClick={() => setShowAll((v) => !v)} data-testid="learning-scope-toggle">
          {showAll ? "Show only this business" : "Show all my businesses"}
        </Button>
      </div>

      {error && (
        <div className="mb-4 rounded-md border border-destructive/20 bg-destructive/5 p-3 text-sm text-[var(--destructive-text)]">
          {error}
        </div>
      )}

      {loadError && (
        <div className="mb-4">
          <Button type="button" onClick={() => scoped.reload()} data-testid="learning-retry">Try again</Button>
        </div>
      )}

      {noBusinessSelected ? (
        <div className="border rounded-lg p-8 text-center text-muted-foreground" data-testid="learning-no-business">
          Choose a business to see its learning, or show all your businesses.
        </div>
      ) : loading ? (
        <CardDashboardSkeleton label="Loading learning information" />
      ) : loadError ? null : candidates.length === 0 ? (
        <div className="border rounded-lg p-8 text-center text-muted-foreground">
          No learning candidates yet. Candidates appear here once a domain records a verified
          outcome (e.g. Finance&rsquo;s action-verification loop).
        </div>
      ) : (
        <section className="space-y-4">
          {candidates.map((c) => {
            const canPromote = ELIGIBLE_FOR_PROMOTION.has(c.eligibilityStatus) && !c.promotionLocked;
            const canReject = !c.promotionLocked;
            const isExpanded = expanded === c.id;
            return (
              <div key={c.id} className="border rounded-lg p-4 bg-card">
                <div className="flex flex-wrap justify-between items-start gap-2">
                  <div>
                    <div className="text-xs uppercase text-muted-foreground">
                      {businessLabel(c.businessId)}
                    </div>
                    <div className="text-sm mt-1">{c.evidenceSummary}</div>
                    <div className="text-xs text-muted-foreground mt-1">
                      Source: {SOURCE_LABEL_MAP[c.evidenceSourceType] ?? c.evidenceSourceType}
                    </div>
                  </div>
                  <div className="text-right">
                    <Badge variant={c.promotionLocked ? "success-accessible" : canPromote ? "default-accessible" : "muted-accessible"}>
                      {ELIGIBILITY_LABEL[c.eligibilityStatus] ?? c.eligibilityStatus}
                    </Badge>
                    {c.promotionLocked && (
                      <div className="text-xs text-muted-foreground mt-1">Promoted (locked)</div>
                    )}
                  </div>
                </div>

                <div className="flex gap-2 mt-3 flex-wrap">
                  <Button onClick={() => toggleExpand(c.id)} disabled={busy}>
                    {isExpanded ? "Hide detail" : "Reviews & rollback history"}
                  </Button>
                  {canPromote && (
                    <Button onClick={() => setPromoteFormFor((id) => (id === c.id ? null : c.id))} disabled={busy}>
                      {promoteFormFor === c.id ? "Cancel promote" : "Promote"}
                    </Button>
                  )}
                  {canReject && (
                    <Button onClick={() => reject(c.id)} disabled={busy}>Reject</Button>
                  )}
                  <Button onClick={() => setReviewFormFor((id) => (id === c.id ? null : c.id))} disabled={busy}>
                    {reviewFormFor === c.id ? "Cancel review" : "Add review"}
                  </Button>
                  {c.promotionLocked && (
                    <Button onClick={() => setRollbackFormFor((id) => (id === c.id ? null : c.id))} disabled={busy}>
                      {rollbackFormFor === c.id ? "Cancel rollback" : "Record rollback"}
                    </Button>
                  )}
                </div>

                {promoteFormFor === c.id && (
                  <form onSubmit={(e) => promote(e, c.id)} className="mt-3 border rounded-lg p-3 bg-background space-y-3">
                    <Select name="sourceLabel" label="Source label" required options={SOURCE_LABELS} />
                    <Button type="submit" disabled={busy}>{busy ? "Promoting…" : "Confirm promotion"}</Button>
                  </form>
                )}

                {reviewFormFor === c.id && (
                  <form onSubmit={(e) => submitReview(e, c.id)} className="mt-3 border rounded-lg p-3 bg-background space-y-3">
                    <div className="grid grid-cols-2 gap-3">
                      <Select name="decision" label="Decision" required options={REVIEW_DECISIONS} />
                    </div>
                    <Input name="reviewNotes" label="Review notes" />
                    <Button type="submit" disabled={busy}>{busy ? "Submitting…" : "Save review"}</Button>
                  </form>
                )}

                {rollbackFormFor === c.id && (
                  <form onSubmit={(e) => submitRollback(e, c.id)} className="mt-3 border rounded-lg p-3 bg-background space-y-3">
                    <div className="grid grid-cols-2 gap-3">
                      <Select name="rollbackCode" label="Rollback code" required options={ROLLBACK_CODES} />
                    </div>
                    <Input name="rollbackReason" label="Rollback reason" required />
                    <Button type="submit" disabled={busy}>{busy ? "Recording…" : "Confirm rollback"}</Button>
                  </form>
                )}

                {isExpanded && (
                  <div className="mt-3 grid grid-cols-2 gap-4">
                    <div>
                      <h3 className="text-sm font-semibold mb-2">
                        Reviews ({(reviewsByCandidate[c.id] ?? []).length})
                      </h3>
                      <div className="space-y-2">
                        {(reviewsByCandidate[c.id] ?? []).map((r: any) => (
                          <div key={r.id} className="border-l-4 pl-3 py-1" style={{ borderColor: "#94a3b8" }}>
                            <div className="text-xs font-medium">{REVIEW_DECISION_LABEL[r.decision] ?? r.decision} &middot; {INDEPENDENCE_LABEL[r.independence] ?? INDEPENDENCE_LABEL.UNKNOWN}</div>
                            {r.reviewNotes && <div className="text-xs text-muted-foreground">{r.reviewNotes}</div>}
                          </div>
                        ))}
                        {(reviewsByCandidate[c.id] ?? []).length === 0 && (
                          <p className="text-xs text-muted-foreground">No reviews yet.</p>
                        )}
                      </div>
                    </div>
                    <div>
                      <h3 className="text-sm font-semibold mb-2">
                        Rollback history ({(rollbacksByCandidate[c.id] ?? []).length})
                      </h3>
                      <div className="space-y-2">
                        {(rollbacksByCandidate[c.id] ?? []).map((rb: any) => (
                          <div key={rb.id} className="border-l-4 pl-3 py-1" style={{ borderColor: "#f59e0b" }}>
                            <div className="text-xs font-medium">{ROLLBACK_CODE_LABEL[rb.rollbackCode] ?? rb.rollbackCode}</div>
                            <div className="text-xs text-muted-foreground">{rb.rollbackReason}</div>
                          </div>
                        ))}
                        {(rollbacksByCandidate[c.id] ?? []).length === 0 && (
                          <p className="text-xs text-muted-foreground">Never rolled back.</p>
                        )}
                      </div>
                    </div>
                  </div>
                )}
              </div>
            );
          })}
        </section>
      )}
    </PageContainer>
  );
}

export default withBusinessScopeReset(OwnerLearningGovernancePage);
