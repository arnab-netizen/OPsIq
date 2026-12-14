"use client";

/**
 * /admin/overview — concise operator overview: beta cohort usage, request
 * pipeline, customer counts, and system readiness. Reuses only existing,
 * reliable data (GET /api/admin/overview). No fake observability, no
 * secrets/infra credentials.
 */

import { useEffect, useState } from "react";
import { Badge, LoadingState, Button } from "@/ui/primitives";
import { GovernedEmptyState } from "@/components/ui/GovernedEmptyState";
import { classifyOperatorError } from "@/lib/operator-error-governance";

interface OverviewData {
  capacity: { admitted: number; verified: number; pending: number; ledger: number; limit: number; admissionMode: string; source: string };
  journey: {
    windowDays: number;
    truncated: boolean;
    steps: Array<{ key: string; label: string; count: number }>;
    failures: Array<{ key: string; label: string; count: number }>;
  } | null;
  requests: { requested: number; invited: number; revoked: number; rejected: number };
  customers: { registered: number; awaitingVerification: number; active: number; verifiedNoPassword: number };
  readiness: { status: string; checks: Record<string, boolean> };
  quickbooks?: {
    connections: { active: number; reauthRequired: number; disconnected: number; error: number };
    activeHealth: { neverSynced: number; baselining: number; failing: number; stale: number };
    lastFailureCodes: Record<string, number>;
    staleAfterHours: number;
  } | null;
}

interface PageState {
  data: OverviewData | null;
  loading: boolean;
  error: string | null;
  forbidden: boolean;
}

/** Must match JOURNEY_WINDOW_PRESETS in src/app/api/admin/overview/route.ts -- the route rejects any other value. */
const JOURNEY_WINDOW_PRESETS = [7, 30, 90] as const;

async function fetchOverview(windowDays: number): Promise<OverviewData> {
  const res = await fetch(`/api/admin/overview?windowDays=${windowDays}`);
  if (!res.ok) {
    if (res.status === 403) {
      const err = new Error("Forbidden") as Error & { httpStatus?: number };
      err.httpStatus = 403;
      throw err;
    }
    throw new Error("Failed to load overview");
  }
  return res.json();
}

async function loadAndApply(setState: (updater: PageState | ((prev: PageState) => PageState)) => void, windowDays: number): Promise<void> {
  setState((s) => ({ ...s, loading: true, error: null, forbidden: false }));
  try {
    const data = await fetchOverview(windowDays);
    setState({ data, loading: false, error: null, forbidden: false });
  } catch (error) {
    const tagged = error as Error & { httpStatus?: number };
    if (tagged.httpStatus === 403) {
      setState({ data: null, loading: false, error: null, forbidden: true });
      return;
    }
    const governed = classifyOperatorError(error instanceof Error ? error : new Error(String(error)), { context: "load" });
    setState({ data: null, loading: false, error: governed.operatorMessage, forbidden: false });
  }
}

function StatTile({ label, value, sublabel }: { label: string; value: string | number; sublabel?: string }) {
  return (
    <div className="rounded-lg border p-4">
      <p className="text-sm text-muted-foreground">{label}</p>
      <p className="mt-1 text-2xl font-semibold">{value}</p>
      {sublabel && <p className="mt-1 text-xs text-muted-foreground">{sublabel}</p>}
    </div>
  );
}

export default function AdminOverviewPage() {
  const [state, setState] = useState<PageState>({ data: null, loading: true, error: null, forbidden: false });
  const [windowDays, setWindowDays] = useState<number>(7);

  useEffect(() => {
    void loadAndApply(setState, windowDays);
  }, [windowDays]);

  if (state.loading) return <LoadingState message="Loading overview..." />;
  if (state.forbidden) return <GovernedEmptyState reason="permission_denied" />;
  if (state.error) {
    return (
      <div className="p-6">
        <div className="rounded-lg border border-red-200 bg-red-50 p-4">
          <p className="text-sm font-medium text-red-700">{state.error}</p>
          <Button variant="outline" size="sm" className="mt-3" onClick={() => void loadAndApply(setState, windowDays)}>
            Try again
          </Button>
        </div>
      </div>
    );
  }
  if (!state.data) return <GovernedEmptyState reason="no_data" />;

  const { capacity, requests, customers, readiness, journey, quickbooks } = state.data;

  return (
    <div className="space-y-6 p-4 sm:p-6">
      <div>
        <h1 className="text-3xl font-bold">Administration overview</h1>
        <p className="text-gray-600">Beta cohort usage, request pipeline, and system readiness.</p>
        <p className="mt-1 text-sm"><a className="underline" href="/admin/commercial">Genuine customers (verified external only) →</a> The counts below include internal, QA and test accounts and are not customer adoption.</p>
      </div>

      <section className="space-y-3">
        <h2 className="text-lg font-semibold">Beta cohort usage</h2>
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-4">
          <StatTile
            label="Beta cohort usage"
            value={`${capacity.admitted} / ${capacity.limit}`}
            sublabel={`Admission mode: ${capacity.admissionMode}${capacity.source === "legacy" ? " (legacy env — not yet initialized)" : ""}. ${capacity.verified} verified + ${capacity.pending} waiting to verify (a waiting place lapses after 24 hours).`}
          />
          <StatTile label="Requested" value={requests.requested} />
          <StatTile label="Invited" value={requests.invited} />
          <StatTile label="Revoked / Rejected" value={`${requests.revoked} / ${requests.rejected}`} />
        </div>
      </section>

      <section className="space-y-3">
        <h2 className="text-lg font-semibold">Customers</h2>
        <div className="grid grid-cols-2 gap-4 sm:grid-cols-3">
          <StatTile label="Registered" value={customers.registered} />
          <StatTile label="Awaiting verification" value={customers.awaitingVerification} />
          <StatTile label="Verified, no password" value={customers.verifiedNoPassword} sublabel="Confirmed their email but never chose a password" />
          <StatTile label="Active" value={customers.active} />
        </div>
      </section>

      <section className="space-y-3" data-testid="journey-funnel">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-lg font-semibold">Signup to first value{journey ? ` (last ${journey.windowDays} days)` : ""}</h2>
          <div className="flex gap-1" role="group" aria-label="Reporting window">
            {JOURNEY_WINDOW_PRESETS.map((days) => (
              <Button
                key={days}
                type="button"
                variant={windowDays === days ? "primary" : "outline"}
                size="sm"
                aria-pressed={windowDays === days}
                onClick={() => setWindowDays(days)}
              >
                {days}d
              </Button>
            ))}
          </div>
        </div>
        {!journey && <p className="text-sm text-muted-foreground">The journey counts couldn&rsquo;t load. The rest of this page is unaffected.</p>}
        {journey && (
          <>
            <ol className="grid grid-cols-1 gap-2 sm:grid-cols-2" data-testid="journey-steps">
              {journey.steps.map((step) => (
                <li key={step.key} className="flex items-center justify-between gap-3 rounded-lg border p-3">
                  <span className="text-sm">{step.label}</span>
                  <span className="text-lg font-semibold" data-testid={`journey-${step.key}`}>{step.count}</span>
                </li>
              ))}
            </ol>
            <h3 className="text-base font-semibold">Things that went wrong</h3>
            <ul className="grid grid-cols-1 gap-2 sm:grid-cols-2" data-testid="journey-failures">
              {journey.failures.map((f) => (
                <li key={f.key} className="flex items-center justify-between gap-3 rounded-lg border p-3">
                  <span className="text-sm">{f.label}</span>
                  <span className={`text-lg font-semibold ${f.count > 0 ? "text-destructive" : ""}`}>{f.count}</span>
                </li>
              ))}
            </ul>
            <p className="text-xs text-muted-foreground">
              Counts of people and events only. No names, emails or financial figures are shown here.
              {journey.truncated ? " This window had more events than can be counted exactly, so the numbers are a minimum." : ""}
            </p>
          </>
        )}
      </section>

      <section className="space-y-3" data-testid="qbo-health">
        <h2 className="text-lg font-semibold">QuickBooks sync health</h2>
        {!quickbooks && <p className="text-sm text-muted-foreground">QuickBooks health couldn&rsquo;t load. The rest of this page is unaffected.</p>}
        {quickbooks && (
          <>
            <div className="grid grid-cols-2 gap-4 sm:grid-cols-4">
              <StatTile label="Connected" value={quickbooks.connections.active} />
              <StatTile label="Need reconnecting" value={quickbooks.connections.reauthRequired} />
              <StatTile label="Failing" value={quickbooks.activeHealth.failing} sublabel="Connected, last refresh failed" />
              <StatTile label="Stale" value={quickbooks.activeHealth.stale} sublabel={`No successful refresh in ${quickbooks.staleAfterHours} hours`} />
            </div>
            <p className="text-xs text-muted-foreground">
              Counts only: {quickbooks.activeHealth.neverSynced} connected but not yet imported, {quickbooks.activeHealth.baselining} importing,
              {" "}{quickbooks.connections.disconnected} disconnected.
              {Object.keys(quickbooks.lastFailureCodes).length > 0 ? ` Last failure causes: ${Object.entries(quickbooks.lastFailureCodes).map(([k, v]) => `${k} ×${v}`).join(", ")}.` : ""}
              {" "}No companies, tokens or figures are shown here.
            </p>
          </>
        )}
      </section>

      <section className="space-y-3">
        <h2 className="text-lg font-semibold">System readiness</h2>
        <div className="flex items-center gap-2">
          <Badge variant={readiness.status === "READY" ? "success" : readiness.status === "DEGRADED_NON_BLOCKING" ? "outline" : "destructive"}>
            {readiness.status}
          </Badge>
          <span className="text-sm text-muted-foreground">
            {Object.entries(readiness.checks)
              .map(([k, v]) => `${k}: ${v ? "ok" : "fail"}`)
              .join(", ")}
          </span>
        </div>
      </section>
    </div>
  );
}
