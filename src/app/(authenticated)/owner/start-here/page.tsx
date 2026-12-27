"use client";

/**
 * START HERE — persistent, resumable guided setup. A real usability test's headline failure was
 * "I don't know where to start." This is not a tooltip tour: every step's completion is derived
 * from real backend state (see src/domain/owner-mode/start-here.ts), so leaving and returning
 * shows exactly the same progress — there is no separate "seen the tour" flag to lose.
 */

import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { Button, CardDashboardSkeleton, PageHeader, PageContainer } from "@/ui/primitives";
import { useActiveBusiness } from "@/context/active-business-context";
import { staleEvidenceNotice } from "@/domain/owner-mode/owner-onboarding";
import { withBusinessScopeReset } from "@/lib/business-scope/with-business-scope-reset";
import { toOperatorSafeError } from "@/lib/operator-safe-errors";
import {
  computeStartHereSteps, hasEngagedPriorityForBusiness,
  nextStartHereStep,
  type StartHereStep,
} from "@/domain/owner-mode/start-here";

/* eslint-disable @typescript-eslint/no-explicit-any, react-hooks/set-state-in-effect -- runtime onboarding payload is untyped; fetch-on-mount is intentional */

const FETCH_TIMEOUT_MS = 10_000;
const ANALYZE_FAILURE_FALLBACK = "We couldn't analyze your business right now. Your information is still saved — try again in a moment.";
const ANALYZE_NOTHING_ELIGIBLE_FALLBACK = "Add more business data before OpsIQ can run your first analysis.";

interface AnalyzeBusinessResult {
  analyzed: string[];
  skipped: string[];
  rateLimited: string[];
  failed: Array<{ domain: string; reason: string }>;
}

async function api(path: string, init?: RequestInit) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  try {
    const res = await fetch(path, { headers: { "Content-Type": "application/json" }, signal: controller.signal, ...init });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data?.error?.message || data?.error || `Request failed (${res.status})`);
    return data;
  } finally {
    clearTimeout(timer);
  }
}

function StartHerePageBody() {
  const router = useRouter();
  const { activeBusinessId, activeBusiness, needsBusinessRecovery, loading: contextLoading } = useActiveBusiness();
  const [steps, setSteps] = useState<StartHereStep[] | null>(null);
  const [canRunFirstDiagnosis, setCanRunFirstDiagnosis] = useState(false);
  const [staleNotice, setStaleNotice] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<unknown>(null);
  const [analyzing, setAnalyzing] = useState(false);
  const [analyzeError, setAnalyzeError] = useState<string | null>(null);
  // This page body is remounted per business (withBusinessScopeReset). An analysis started for the
  // previous business can still resolve after the owner switched; its continuation must not navigate
  // the owner (router.push is a shared side effect that remounting does not neutralise).
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);

  const handleAnalyze = useCallback(async () => {
    if (!activeBusinessId) return;
    setAnalyzing(true);
    setAnalyzeError(null);
    try {
      const result = (await api(`/api/owner/businesses/${activeBusinessId}/analyze`, {
        method: "POST",
      })) as AnalyzeBusinessResult;
      // The route always answers 200 with a per-domain result -- HTTP success alone does not mean
      // analysis happened. Only navigate to the cockpit when at least one domain actually produced
      // a new result; otherwise this would silently claim success on a run that analyzed nothing.
      if (!mountedRef.current) return;
      if (result.analyzed.length > 0) {
        router.push("/owner/cockpit");
        return;
      }
      setAnalyzeError(
        result.failed.length > 0 || result.rateLimited.length > 0
          ? ANALYZE_FAILURE_FALLBACK
          : ANALYZE_NOTHING_ELIGIBLE_FALLBACK
      );
      setAnalyzing(false);
    } catch {
      if (!mountedRef.current) return;
      // Never the caught error's own .message here (not a governed public-safe string) --
      // the entered data is untouched either way, only the analyze call itself failed.
      setAnalyzeError(ANALYZE_FAILURE_FALLBACK);
      setAnalyzing(false);
    }
  }, [activeBusinessId, router]);

  const load = useCallback(async (businessId: string) => {
    setLoading(true);
    setError(null);
    try {
      const [onboarding, processExecution] = await Promise.all([
        api(`/api/owner/onboarding?businessId=${businessId}`),
        api(`/api/owner/process-execution?businessId=${encodeURIComponent(businessId)}`),
      ]);
      if (onboarding.found === false) {
        setSteps(null);
        return;
      }
      const tasks: any[] = processExecution?.tasks ?? [];
      const hasEngagedAPriority = hasEngagedPriorityForBusiness(tasks, businessId);
      const computed = computeStartHereSteps({
        businessBasicsComplete: true,
        canRunFirstDiagnosis: onboarding.canRunFirstDiagnosis === true,
        missingMinimum: onboarding.missingMinimum ?? [], suppliedCategories: onboarding.suppliedCategories ?? [],
        requirements: onboarding.requirements,
        hasEngagedAPriority,
      });
      setSteps(computed);
      setCanRunFirstDiagnosis(onboarding.canRunFirstDiagnosis === true);
      setStaleNotice(staleEvidenceNotice(onboarding.evidenceFreshness));
    } catch (e) {
      setError(e);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (contextLoading || needsBusinessRecovery) return;
    if (!activeBusinessId) {
      setLoading(false);
      return;
    }
    void load(activeBusinessId);
  }, [contextLoading, activeBusinessId, needsBusinessRecovery, load]);

  if (contextLoading || loading) {
    return (
      <PageContainer narrow>
        <CardDashboardSkeleton />
      </PageContainer>
    );
  }

  if (needsBusinessRecovery) {
    return (
      <PageContainer narrow>
        <p className="text-sm text-muted-foreground">Choose a business above to continue setup.</p>
      </PageContainer>
    );
  }

  if (!activeBusinessId || !steps) {
    return (
      <PageContainer narrow>
        <div className="mb-4">
          <PageHeader
            title="Start here"
            description="Add your business first, then come back here to get OpsIQ working for it."
          />
        </div>
        <Link href="/owner/data">
          <Button>Add your business</Button>
        </Link>
      </PageContainer>
    );
  }

  const businessName = activeBusiness?.name ?? "your business";
  const next = nextStartHereStep(steps);
  const completedCount = steps.filter((s) => s.complete).length;

  return (
    <PageContainer narrow data-testid="start-here-page">
      <div className="mb-6">
        <PageHeader title="Start here" description={`Get OpsIQ working for ${businessName}`} />
      </div>

      {error != null && <p role="alert" className="text-sm text-destructive mb-4" data-testid="start-here-load-error">{toOperatorSafeError(error, "load").error}</p>}

      {canRunFirstDiagnosis && (
        <div className="mb-6 border-l-2 pl-5 py-1" style={{ borderColor: "var(--accent-ink)" }} data-testid="start-here-first-read-available">
          <p className="text-sm font-medium text-foreground">
            {staleNotice ? "You have enough information for a first read, but your figures are out of date." : "You already have enough information for a first read."}
          </p>
          {staleNotice && <p className="mt-1 text-sm text-muted-foreground" data-testid="start-here-stale-evidence">{staleNotice}</p>}
          <p className="mt-1 text-sm text-muted-foreground">
            OpsIQ will analyze every area you&rsquo;ve added data for — no need to visit each one separately.
          </p>
          {analyzeError && <p className="mt-2 text-sm text-destructive" data-testid="start-here-analyze-error">{analyzeError}</p>}
          <Button
            size="sm"
            className="mt-2.5"
            isLoading={analyzing}
            onClick={handleAnalyze}
            data-testid="start-here-analyze-button"
          >
            Analyze my business
          </Button>
        </div>
      )}

      {/* A numbered, left-rule list -- the same treatment Priorities uses for its ranked list --
          instead of five uniform bordered cards with a checkmark-in-a-circle icon each. That card
          pattern is a generic "onboarding checklist" recipe shared by countless SaaS products
          (found during a formal cross-screen audit); this app's own list pattern already fits an
          ordered setup sequence at least as well and reads as the same product as every other
          page here. */}
      <ol className="flex flex-col gap-5" data-testid="start-here-steps">
        {steps.map((step, i) => {
          const isNext = next?.id === step.id;
          return (
            <li
              key={step.id}
              data-testid={`start-here-step-${step.id}`}
              className="border-l-2 pl-5 py-0.5"
              style={{ borderColor: step.complete ? "var(--success-text)" : isNext ? "var(--accent-ink)" : "var(--border)" }}
            >
              <div className="flex flex-wrap items-baseline gap-2">
                <span
                  className="font-display text-base font-semibold tabular-nums"
                  style={{ color: step.complete ? "var(--success-text)" : isNext ? "var(--accent-ink)" : "var(--muted-foreground)" }}
                >
                  {step.complete ? "✓" : i + 1}
                </span>
                <p className={`text-sm font-medium ${isNext ? "text-foreground" : "text-muted-foreground"}`}>
                  {step.label}
                  {!step.applicable && (
                    <span className="ml-2 text-xs font-normal text-muted-foreground">(Not needed for your business)</span>
                  )}
                </p>
              </div>
              {isNext && (
                <>
                  <p className="mt-1.5 text-sm text-muted-foreground">{step.why}</p>
                  <p className="mt-1 text-xs text-muted-foreground">
                    If you skip this for now: {step.ifSkipped}
                  </p>
                  <Link href={step.href} className="mt-2.5 inline-block text-sm font-medium text-[var(--primary-text)] underline hover:no-underline">
                    Continue →
                  </Link>
                </>
              )}
            </li>
          );
        })}
      </ol>

      {!next && (
        <div className="mt-6 border-l-2 pl-5 py-1" style={{ borderColor: "var(--success-text)" }}>
          <p className="text-sm font-medium text-foreground">{staleNotice ? "Basic setup is done, but your figures are out of date." : "Basic setup is complete."}</p>
          <p className="mt-1 text-sm text-muted-foreground">
            OpsIQ can give you a first read. Adding more evidence (see My Business) improves confidence and can unlock additional decisions.
          </p>
        </div>
      )}

      <div className="mt-8 border-t border-border pt-6">
        <p className="text-sm font-medium text-foreground mb-2">Improve OpsIQ&rsquo;s understanding</p>
        <p className="text-sm text-muted-foreground mb-3">
          None of this is required — adding more detail just makes OpsIQ&rsquo;s read of {businessName} more accurate.
        </p>
        <div className="flex flex-wrap gap-2">
          <Link href="/owner/finance"><Button size="sm" variant="outline">Add more financial detail</Button></Link>
          <Link href="/owner/customers"><Button size="sm" variant="outline">Add customer detail</Button></Link>
          <Link href="/owner/operations"><Button size="sm" variant="outline">Add operations detail</Button></Link>
        </div>
      </div>

      <p className="mt-8 text-xs text-muted-foreground">
        {completedCount} of {steps.length} steps done. You can leave and come back anytime — nothing is lost.
      </p>
    </PageContainer>
  );
}

// A-06: the whole page body is remounted per selected business so no previous-business state can survive a switch.
export default withBusinessScopeReset(StartHerePageBody);
