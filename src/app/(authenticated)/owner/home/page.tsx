"use client";

import { presentScore, type ScoreAvailability } from "@/domain/owner-spine/score-availability";
import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { Badge, Button, CardDashboardSkeleton, PageHeader, PageContainer } from "@/ui/primitives";
import { BusinessContextSelector } from "@/components/owner/BusinessContextSelector";
import { CanonicalCockpitLink } from "@/components/owner/CanonicalCockpitLink";
import { useActiveBusiness } from "@/context/active-business-context";
import { humanizeMetricKey } from "@/lib/metric-label";
import { OwnerDecisionCard } from "@/components/owner/OwnerDecisionCard";
import { ownerDecisionCandidateIdForEntity, ownerTargetHref, type CurrentOwnerDecision } from "@/domain/owner-spine/owner-decision";

import { withBusinessScopeReset } from "@/lib/business-scope/with-business-scope-reset";
/* eslint-disable @typescript-eslint/no-explicit-any, react-hooks/set-state-in-effect -- dynamic owner-home payload is untyped; load() fetch-on-mount is intentional */

// Mobile-first §19 owner home: risk-first, money-first, one clear set of next actions,
// every action carries its verification, insights tied to actions. Nothing invented —
// "no data" / "unknown" surfaces are shown honestly.

interface AlertSummary {
  alerts: Array<{ id: string; message: string; severity: string; type: string; entityType?: string | null; entityId?: string | null }>;
  unreadCount: number;
}

const DANGER_VARIANT: Record<string, "success-accessible" | "default-accessible" | "warning-accessible" | "destructive-accessible" | "muted-accessible"> = {
  unknown: "muted-accessible",
  none: "success-accessible",
  low: "default-accessible",
  elevated: "warning-accessible",
  high: "destructive-accessible",
  critical: "destructive-accessible",
};
const SEVERITY_VARIANT: Record<string, "success-accessible" | "default-accessible" | "warning-accessible" | "destructive-accessible"> = {
  critical: "destructive-accessible",
  high: "destructive-accessible",
  medium: "warning-accessible",
  low: "default-accessible",
};
const SEVERITY_LABEL: Record<string, string> = {
  critical: "Critical",
  high: "High",
  medium: "Medium",
  low: "Low",
};
const DANGER_LABEL: Record<string, string> = {
  unknown: "No data",
  none: "None",
  low: "Low",
  elevated: "Elevated",
  high: "High",
  critical: "Critical",
};
const HEALTH_VARIANT = (score: number): "success-accessible" | "default-accessible" | "warning-accessible" | "destructive-accessible" =>
  score >= 70 ? "success-accessible" : score >= 50 ? "default-accessible" : score >= 30 ? "warning-accessible" : "destructive-accessible";

// Verified against the domain nav array in owner/page.tsx (same domain keys, same labels).
const DOMAIN_LABEL: Record<string, string> = {
  finance: "Finance",
  cashflow: "Cashflow",
  sales: "Sales",
  operations: "Operations",
  sop: "Execution",
  marketing: "Marketing",
  strategy: "Strategy",
  recovery: "Recovery",
};

async function api(path: string) {
  const res = await fetch(path, { headers: { "Content-Type": "application/json" } });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data?.error?.message || data?.error || `Request failed (${res.status})`);
  return data;
}

function DangerCard({ label, danger, testId }: { label: string; danger: any; testId?: string }) {
  const level = danger?.level ?? "unknown";
  const levelLabel = DANGER_LABEL[level] ?? level;
  // The server's danger contract decides everything shown: which evidence drives the reading, when it
  // was captured, and whether it is current. A score is shown only for a current reading; an
  // out-of-date one shows only its last-known level and which data to update.
  const lastKnown = danger?.status === "last_known";
  const conflicting = danger?.status === "conflicting";
  // The in-progress current period's figures set this level: labelled as in progress, never as completed.
  const inProgress = danger?.status === "in_progress";
  const asOf = danger?.evidenceAsOf ? new Date(danger.evidenceAsOf).toISOString().slice(0, 10) : null;
  return (
    <div className="border rounded-lg p-3 bg-card" data-testid={testId}>
      <div className="text-xs uppercase text-muted-foreground">{label}</div>
      <div className="mt-1 flex items-center gap-2 flex-wrap">
        <Badge variant={DANGER_VARIANT[level] || "muted-accessible"}>
          {conflicting ? "Signals disagree" : inProgress ? `In progress: ${levelLabel}` : lastKnown ? `Last flagged: ${levelLabel}${danger?.updateDataLabel ? ` — update ${danger.updateDataLabel} data` : ""}` : levelLabel}
        </Badge>
        {!lastKnown && !conflicting && typeof danger?.riskScore === "number" && (
          <span className="text-sm text-muted-foreground">{Math.round(danger.riskScore)}/100</span>
        )}
      </div>
      {danger?.drivenBy && <p className="mt-1 text-xs text-muted-foreground" data-testid={testId ? `${testId}-driven-by` : undefined}>{danger.drivenBy}</p>}
      {asOf && danger?.status !== "unknown" && <p className="mt-0.5 text-xs text-muted-foreground">Figures as of {asOf}</p>}
    </div>
  );
}

function OwnerHomePageBody() {
  const { businesses, activeBusinessId, needsBusinessRecovery, setActiveBusinessId, loading: contextLoading } = useActiveBusiness();
  const [data, setData] = useState<any | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [alertSummary, setAlertSummary] = useState<AlertSummary | null>(null);
  const requestSeq = useRef(0);

  const load = useCallback(async (businessId: string) => {
    const seq = ++requestSeq.current;
    setLoading(true);
    setError(null);
    try {
      const res = await api(`/api/owner/home?businessId=${businessId}`);
      if (requestSeq.current !== seq) return;
      setData(res);
      // Load alert summary (best-effort — must not break home if alerts API is down)
      api("/api/owner/alerts?severity=critical&limit=3")
        .then((d) => { if (requestSeq.current === seq) setAlertSummary({ alerts: d.alerts ?? [], unreadCount: d.unreadCount ?? 0 }); })
        .catch(() => {});
    } catch (e) {
      if (requestSeq.current !== seq) return;
      setError(e instanceof Error ? e.message : "Failed to load");
    } finally {
      if (requestSeq.current === seq) setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (contextLoading) return;
    if (needsBusinessRecovery) return;
    // Invalidate any in-flight load for the previous business so it can never commit afterwards.
    if (!activeBusinessId) { ++requestSeq.current; setData(null); setLoading(false); return; }
    void load(activeBusinessId);
  }, [contextLoading, activeBusinessId, needsBusinessRecovery, load]);

  const onSwitchBusiness = useCallback((id: string) => {
    setLoading(true);
    setActiveBusinessId(id);
  }, [setActiveBusinessId]);

  if (contextLoading || loading) return <CardDashboardSkeleton label="Loading owner home" />;
  if (needsBusinessRecovery) return (
    <PageContainer>
      <p>Your previously selected business is no longer available. Choose a business to continue.</p>
      <BusinessContextSelector businesses={businesses} selectedId={null} onChange={onSwitchBusiness} />
    </PageContainer>
  );

  const s = data?.summary ?? null;

  return (
    <div className="mx-auto max-w-md sm:max-w-2xl md:max-w-4xl">
      <div className="mb-4"><CanonicalCockpitLink from="home" /></div>
      <div className="mb-4">
        <PageHeader
          title="Owner Home"
          description="Risk first. Money first. One clear set of next actions."
          actions={<Link href="/owner"><Button>Command Center</Button></Link>}
        />
        <nav className="flex flex-wrap gap-1.5 mt-3" aria-label="Domain navigation">
          {[
            { label: "Finance", href: "/owner/finance" },
            { label: "Cashflow", href: "/owner/cashflow" },
            { label: "Sales", href: "/owner/sales" },
            { label: "Operations", href: "/owner/operations" },
            { label: "Execution", href: "/owner/execution" },
            { label: "Add business data", href: "/owner/intake" },
            { label: "Approvals", href: "/owner/approvals" },
            { label: "Learning", href: "/owner/learning" },
            { label: "Delegation", href: "/owner/tasks" },
            { label: "Automation", href: "/owner/automation" },
            { label: "Growth Pricing", href: "/owner/growth-pricing" },
          ].map(({ label, href }) => (
            <Link key={href} href={href}>
              <Button className="min-h-[44px] text-xs py-1 px-2">{label}</Button>
            </Link>
          ))}
        </nav>
      </div>

      {error && (
        <div className="mb-4 rounded-md border border-destructive/20 bg-destructive/5 p-3 text-sm text-[var(--destructive-text)]">
          {error}
        </div>
      )}

      {businesses.length === 0 ? (
        <div className="border rounded-lg p-6 text-center text-muted-foreground">
          No businesses yet. Start in <Link href="/owner/finance" className="underline">Finance</Link>.
        </div>
      ) : (
        <>
          <div className="mb-4">
            <BusinessContextSelector
              businesses={businesses}
              selectedId={activeBusinessId}
              onChange={onSwitchBusiness}
            />
          </div>

          {data?.currentOwnerDecision && (
            <div className="mb-5 rounded-lg border bg-card p-4" data-testid="home-owner-decision">
              <OwnerDecisionCard decision={data.currentOwnerDecision as CurrentOwnerDecision} />
            </div>
          )}

          {/* Notifications — never a second priority list. Critical alerts are notifications about a
              risk or compliance breach; when that record is already in the canonical order it is
              linked to its place there instead of being shown as a competing priority. */}
          {alertSummary && (alertSummary.unreadCount > 0 || alertSummary.alerts.length > 0) && (() => {
            const attention = (data?.currentOwnerDecision as CurrentOwnerDecision | undefined)?.attention ?? [];
            const position = (a: { entityType?: string | null; entityId?: string | null }) => {
              const id = ownerDecisionCandidateIdForEntity(a.entityType, a.entityId);
              const i = id ? attention.findIndex((t) => t.candidateId === id) : -1;
              return i;
            };
            return (
              <div className="mb-5 rounded-lg border border-border bg-card p-3" data-testid="home-notifications">
                <div className="flex flex-wrap items-center justify-between gap-2 mb-2">
                  <span className="text-sm font-semibold text-foreground">
                    {alertSummary.unreadCount > 0 ? `Notifications · ${alertSummary.unreadCount} unread` : "Notifications"}
                  </span>
                  <Link href="/owner/alerts" className="text-xs underline">View all →</Link>
                </div>
                {alertSummary.alerts.length > 0 && (
                  <ul className="space-y-1">
                    {alertSummary.alerts.map((a) => {
                      const i = position(a);
                      return (
                        <li key={a.id} className="text-xs text-muted-foreground" data-testid="home-notification">
                          · {a.message}
                          {(i === 0 || (i > 0 && data?.summary)) && <span data-testid="home-notification-linked"> — {i === 0 ? "this is your main target" : `item ${i + 1} in the order below`}</span>}
                        </li>
                      );
                    })}
                  </ul>
                )}
              </div>
            );
          })()}

          {!data?.hasData || !s ? (
            <div className="border rounded-lg p-6 text-center text-muted-foreground">
              No business condition yet. Run a diagnosis in{" "}
              <Link href="/owner/finance" className="underline">Finance</Link> to populate your home.
            </div>
          ) : (
            <div className="space-y-5">
              {/* Business health */}
              <section className="border rounded-lg p-4 bg-card text-center">
                <div className="text-xs uppercase text-muted-foreground">Business health</div>
                <div className="mt-1 flex flex-wrap justify-center gap-2">
                  {(() => {
                    // The server's dataSufficiency contract decides whether health may be shown as a score (UNKNOWN is never healthy).
                    const availability: ScoreAvailability =
                      s.dataSufficiency?.status === "insufficient" ? "WITHHELD" : s.dataSufficiency?.status === "caution" ? "PARTIAL" : "FULL";
                    const shown = presentScore("health", s.businessHealthScore, availability);
                    return (
                      <Badge variant={availability === "FULL" ? HEALTH_VARIANT(s.businessHealthScore) : "muted-accessible"} data-testid="home-business-health">
                        {availability === "WITHHELD" ? shown.value : availability === "PARTIAL" ? `${shown.value} so far` : shown.value}
                      </Badge>
                    );
                  })()}
                  {typeof s.dataConfidenceScore === "number" && (
                    <Badge variant="muted-accessible">
                      data completeness {Math.round(s.dataConfidenceScore)}/100
                    </Badge>
                  )}
                </div>
              </section>

              {/* Danger surfaces (money first, then execution) */}
              <section className="grid grid-cols-2 md:grid-cols-5 gap-2">
                <DangerCard label="Cash danger" danger={s.cashDanger} testId="home-cash-danger" />
                <DangerCard label="Financial danger" danger={s.financialDanger} testId="home-financial-danger" />
                <DangerCard label="Sales danger" danger={s.salesDanger} testId="home-sales-danger" />
                <DangerCard label="Operations danger" danger={s.operationsDanger} testId="home-operations-danger" />
                <DangerCard label="Execution danger" danger={s.executionDanger} testId="home-execution-danger" />
              </section>

              {/* Today's open work — the canonical owner-attention order, rendered exactly as the server
                  resolved it (main target first). This page never re-sorts or re-elects. */}
              <section className="border-2 border-foreground/10 rounded-lg p-4 bg-card" data-testid="home-attention-order">
                <div className="text-xs uppercase text-muted-foreground mb-2">Everything open, in the order to handle it</div>
                {(data?.currentOwnerDecision?.attention ?? []).length === 0 ? (
                  <p className="text-sm text-muted-foreground">No open actions from diagnosed domains — run a diagnosis in each domain to see required actions.</p>
                ) : (
                  <div className="space-y-1">
                    {(data.currentOwnerDecision as CurrentOwnerDecision).attention.map((a, i) => (
                      <Link
                        key={a.candidateId}
                        href={i === 0 ? ownerTargetHref(a) : a.targetRoute}
                        data-testid="home-attention-item"
                        className="block w-full py-3 px-3 rounded-lg border-b hover:bg-accent/50 transition-colors min-h-[44px]"
                      >
                        <div className="font-semibold text-sm">{i + 1}. {a.title}{i === 0 ? " — main target" : ""}</div>
                        <div className="text-xs text-muted-foreground flex flex-wrap gap-x-2 items-center mt-0.5">
                          <Badge variant="muted-accessible">{a.domainLabel}</Badge>
                          {/* A refresh item's severity is what the out-of-date figures last showed, not a current reading. */}
                          {a.severity && <span>{a.source === "evidence_refresh" ? `last flagged: ${a.severity}` : a.severity}</span>}
                        </div>
                      </Link>
                    ))}
                  </div>
                )}
              </section>

              {/* Top risks + opportunities side-by-side on tablet */}
              <div className="md:grid md:grid-cols-2 md:gap-4 space-y-5 md:space-y-0">
              {/* Top 3 risks */}
              <section className="border rounded-lg p-4 bg-card">
                <div className="text-xs uppercase text-muted-foreground mb-2">Top risks <span className="normal-case">(what was found — not an action order)</span></div>
                {s.top3Risks.length === 0 ? (
                  <p className="text-sm text-muted-foreground">No risks from diagnosed domains — run a domain diagnosis to surface risks.</p>
                ) : (
                  <div className="space-y-2">
                    {s.top3Risks.map((r: any) => (
                      <div key={`${r.domain}-${r.code}`} className="flex justify-between items-start gap-2 border-b pb-2">
                        <div>
                          <div className="text-sm font-medium">{r.title}</div>
                          <div className="text-xs text-muted-foreground">{DOMAIN_LABEL[r.domain] ?? r.domain} · impact {Math.round(r.impactScore)}</div>
                        </div>
                        <Badge variant={SEVERITY_VARIANT[r.severity] || "default-accessible"} data-testid="home-top-risk-severity">
                          {r.lastFlagged ? `Last flagged: ${SEVERITY_LABEL[r.severity] ?? r.severity} — figures need updating` : (SEVERITY_LABEL[r.severity] ?? r.severity)}
                        </Badge>
                      </div>
                    ))}
                  </div>
                )}
              </section>

              {/* Top 3 opportunities */}
              <section className="border rounded-lg p-4 bg-card md:mt-0">
                <div className="text-xs uppercase text-muted-foreground mb-2">Top opportunities <span className="normal-case">(what was found — your main target decides what comes first)</span></div>
                {s.top3Opportunities.length === 0 ? (
                  <p className="text-sm text-muted-foreground">No opportunities from diagnosed domains — run a domain diagnosis to surface opportunities.</p>
                ) : (
                  <div className="space-y-2">
                    {s.top3Opportunities.map((o: any) => (
                      <div key={`${o.domain}-${o.code}`} className="flex justify-between items-start gap-2 border-b pb-2">
                        <div>
                          <div className="text-sm font-medium">{o.title}</div>
                          <div className="text-xs text-muted-foreground">{DOMAIN_LABEL[o.domain] ?? o.domain}{o.lastFlagged ? " · last flagged — figures need updating" : ""}</div>
                        </div>
                        <Badge variant="success-accessible">impact {Math.round(o.impactScore)}</Badge>
                      </div>
                    ))}
                  </div>
                )}
              </section>
              </div>

              {/* Last verified improvement */}
              <section className="border rounded-lg p-4 bg-card">
                <div className="text-xs uppercase text-muted-foreground">Last verified improvement</div>
                {s.lastVerifiedImprovement ? (
                  <div className="mt-1 text-sm">
                    <div className="font-medium">{s.lastVerifiedImprovement.actionTitle}</div>
                    <div className="text-xs text-muted-foreground">
                      {DOMAIN_LABEL[s.lastVerifiedImprovement.domain] ?? s.lastVerifiedImprovement.domain} · {humanizeMetricKey(s.lastVerifiedImprovement.metric)}:{" "}
                      {s.lastVerifiedImprovement.beforeValue ?? "—"} → {s.lastVerifiedImprovement.afterValue ?? "—"} ·{" "}
                      {new Date(s.lastVerifiedImprovement.verifiedAt).toLocaleDateString()}
                    </div>
                  </div>
                ) : (
                  <p className="text-sm text-muted-foreground mt-1">
                    No verified improvement yet — complete and verify an action to see proof here.
                  </p>
                )}
              </section>
            </div>
          )}
        </>
      )}
    </div>
  );
}

// A-06: the whole page body is remounted per selected business so no previous-business state can survive a switch.
export default withBusinessScopeReset(OwnerHomePageBody);
