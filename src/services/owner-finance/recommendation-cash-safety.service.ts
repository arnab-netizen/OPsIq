/**
 * Modules 4 & 5 — cash/finance-safety enforcement at recommendation promotion (Formal Consulting Mode).
 *
 * The pure gate and its sensitivity rules are the pre-consolidation gate's, unchanged
 * (cash-safety-gate.ts: the WORSE of the cash and survival states; a missing half is AT_RISK — growth
 * blocked, non-growth allowed). No Owner-Mode source arbitration happens here.
 *
 * Which states it is given — TEMPORARY UNSCOPED-CONSULTING FAIL-SAFE. A recommendation belongs to an
 * engagement, which carries no owner business. So:
 *   - each real business contributes ONE state (consultingBusinessEvidenceState, below);
 *   - several real businesses → the WORST contributed state across them. Never an average, never the
 *     latest-inserted business (the base's accidental "last written business wins"), never looser than
 *     any one business's own reading;
 *   - no business with any reading → AT_RISK (both halves missing).
 * What one business contributes, per half (Cash flow's cashflowState, Finance's survivalState), from its
 * current diagnosis cycle (current-diagnosis-cycle.ts order) over COMPLETED periods (currentEvidenceWhere):
 *   - a completed half is used as recorded, WHATEVER ITS AGE: Consulting keeps the pre-consolidation
 *     completed-reading contract (548908a8 used the latest persisted states with no age cutoff). Owner
 *     Mode's freshness policy (OWNER_DECISION_STALE_EVIDENCE_DAYS: stale → refresh, low confidence, no
 *     current-safety claim) is NOT Consulting's — Owner freshness policy != Consulting compatibility policy;
 *   - a Finance half whose snapshot was AMENDED and not yet re-diagnosed keeps its last-known state only
 *     when that state is unsafe (the last completed Finance diagnosis is never replaced by an OLDER
 *     period's cycle, and an amended SAFE/WATCH is not proof of safety): a SAFE/WATCH amended half counts
 *     as missing;
 *   - a half whose material cash evidence is incomplete (Cash flow: total cash not established from BOTH components,
 *     read through the read-time projection; Finance: liquidity unconfirmed) counts, when SAFE/WATCH, as MISSING — never
 *     affirmative proof of safety (an unsafe half keeps its own state);
 *   - a missing half is AT_RISK (the base's missing-half rule: growth blocked, non-growth allowed);
 *   - the in-progress current period (PROVISIONAL — provisional-cash-finance.ts) only tightens: effective =
 *     worse(completed state, provisional state); provisional SAFE/WATCH alone never proves safety (the
 *     missing halves stay AT_RISK); a genuinely future period never counts.
 * With one real business and completed, unamended figures (of any age) this is exactly the base rule
 * (worse of the two halves). It is a fail-safe for Consulting recommendations that cannot be attributed to
 * one business — not Owner-Mode arbitration (current-cash-finance-reading.ts) — and it is replaced once
 * recommendations carry their business.
 * Enforced only when the workspace opted into the Owner Mode governance suite (same flag as M1/M2/M3).
 */

import {
  assertCashSafetyForPromotion,
  worseState,
  type FinancialHealthState,
} from "@/domain/owner-finance/cash-safety-gate";
import { mapImpactAreaToSensitivity, RecommendationSensitivity } from "@/domain/owner-mode/recommendation-input-quality-gate";
import { CURRENT_DIAGNOSIS_CYCLE_ORDER, currentEvidenceWhere } from "@/services/owner-spine/current-diagnosis-cycle";
import { cashFlowEvidenceGaps, financeEvidenceGaps } from "@/services/owner-spine/current-cash-finance-reading";
import { projectCashflowCycleRow } from "@/domain/owner-cashflow/cycle-projection";
import { loadProvisionalCashFinance, type ProvisionalCashFinanceDb } from "@/services/owner-spine/provisional-cash-finance";

import { evidenceCompletionCutoff } from "@/domain/owner-finance/period-timing";
const VALID_STATES = new Set(["SAFE", "WATCH", "AT_RISK", "CRITICAL", "INSOLVENT_RISK"]);

function validState(v: string | null | undefined): FinancialHealthState | null {
  return v && VALID_STATES.has(v) ? (v as FinancialHealthState) : null;
}

/**
 * The state one business contributes, or null when it has no valid current reading at all. A missing
 * half is AT_RISK (blocks growth, allows non-growth — the spec requires proven cash safety before
 * growth, not before everything).
 */
export function consultingBusinessCashState(cash: string | null | undefined, finance: string | null | undefined): FinancialHealthState | null {
  const c = validState(cash);
  const f = validState(finance);
  if (c === null && f === null) return null;
  return worseState(c ?? "AT_RISK", f ?? "AT_RISK");
}

const SAFE_STATES = new Set(["SAFE", "WATCH"]);

/** One half's completed reading: its state and snapshot (period, amendment). */
export interface ConsultingHalfRead {
  state: string | null | undefined;
  snapshot?: { periodEnd?: unknown; supersededById?: unknown } | null;
  /**
   * The half's material cash evidence is incomplete (Cash flow: total cash not established from BOTH components; Finance:
   * liquidity unconfirmed). A SAFE/WATCH half in that condition is not proof of safety: it counts as MISSING (AT_RISK —
   * growth blocked, non-growth allowed), exactly like an amended SAFE/WATCH half. An unsafe half keeps its own state.
   */
  evidenceGap?: boolean;
}

/**
 * What one business contributes (see the module doc): each completed half as recorded (no age cutoff) — an
 * amended Finance half kept only while unsafe; the missing-half rule; then tightened (never relaxed) by the
 * in-progress period. null when the business has no reading at all.
 */
export function consultingBusinessEvidenceState(
  cash: ConsultingHalfRead | null,
  finance: ConsultingHalfRead | null,
  provisional: { cash?: { state?: string | null } | null; finance?: { state?: string | null } | null } | null,
  nowMs: number
): FinancialHealthState | null {
  const half = (r: ConsultingHalfRead | null): FinancialHealthState | null => {
    const st = validState(r?.state ?? null);
    if (st === null) return null;
    // A period that has not ended is never a completed reading (the query already excludes it; re-checked).
    const periodEnd = r?.snapshot?.periodEnd instanceof Date ? r.snapshot.periodEnd.getTime() : typeof r?.snapshot?.periodEnd === "string" ? Date.parse(r.snapshot.periodEnd) : null;
    if (periodEnd !== null && Number.isFinite(periodEnd) && periodEnd > evidenceCompletionCutoff(new Date(nowMs)).getTime()) return null;
    const amended = r?.snapshot?.supersededById !== null && r?.snapshot?.supersededById !== undefined;
    // A safe-looking half is proof of safety only while it is current-as-amended AND its cash evidence is complete.
    return (!amended && r?.evidenceGap !== true) || !SAFE_STATES.has(st) ? st : null;
  };
  const anyCompleted = validState(cash?.state ?? null) !== null || validState(finance?.state ?? null) !== null;
  const completed = anyCompleted ? consultingBusinessCashState(half(cash) ?? "AT_RISK", half(finance) ?? "AT_RISK") : null;
  // The in-progress period's states only tighten (worse of); none → the completed state as is.
  let prov: FinancialHealthState | null = null;
  for (const st of [validState(provisional?.cash?.state ?? null), validState(provisional?.finance?.state ?? null)]) {
    if (st) prov = prov ? worseState(prov, st) : st;
  }
  if (prov === null) return completed;
  return worseState(completed ?? "AT_RISK", prov);
}

/** The worst contributed state across businesses; AT_RISK when none has a valid current reading. */
export function consultingWorstCashState(states: ReadonlyArray<FinancialHealthState | null>): FinancialHealthState {
  let out: FinancialHealthState | null = null;
  for (const s of states) if (s) out = out ? worseState(out, s) : s;
  return out ?? "AT_RISK";
}

interface CashDb extends ProvisionalCashFinanceDb {
  clientAccount: {
    findUnique(args: { where: { id: string }; select: { requireBusinessImpactAssessment: true } }): Promise<{ requireBusinessImpactAssessment: boolean } | null>;
  };
  ownerBusiness: {
    findMany(args: {
      where: { workspaceId: string; isActive: true; isFixtureBusiness: false };
      select: { id: true };
    }): Promise<Array<{ id: string }>>;
  };
  ownerCashflowCycle: {
    findFirst(args: {
      where: Record<string, unknown>;
      orderBy: typeof CURRENT_DIAGNOSIS_CYCLE_ORDER;
      select: Record<string, unknown>;
    }): Promise<unknown>;
  };
  ownerFinanceCycle: {
    findFirst(args: {
      where: Record<string, unknown>;
      orderBy: typeof CURRENT_DIAGNOSIS_CYCLE_ORDER;
      select: Record<string, unknown>;
    }): Promise<unknown>;
  };
  recommendation: {
    findUnique(args: { where: { id: string; workspaceId: string }; select: { findingId: true } }): Promise<{ findingId: string | null } | null>;
  };
  finding: {
    findFirst(args: { where: { id: string; engagement: { workspaceId: string } }; select: { impactArea: true } }): Promise<{ impactArea: string | null } | null>;
  };
}

export interface CashDeps {
  db: CashDb;
}

async function resolveDefaultDeps(): Promise<CashDeps> {
  const { db } = await import("@/lib/db");
  return { db: db as unknown as CashDb };
}

export async function isCashSafetyGateEnabled(workspaceId: string, injected?: CashDeps): Promise<boolean> {
  const deps = injected ?? (await resolveDefaultDeps());
  const row = await deps.db.clientAccount.findUnique({ where: { id: workspaceId }, select: { requireBusinessImpactAssessment: true } });
  return row?.requireBusinessImpactAssessment === true;
}

async function resolveSensitivity(recommendationId: string, workspaceId: string, deps: CashDeps): Promise<RecommendationSensitivity> {
  const rec = await deps.db.recommendation.findUnique({ where: { id: recommendationId, workspaceId }, select: { findingId: true } });
  if (!rec?.findingId) return RecommendationSensitivity.GENERAL;
  const finding = await deps.db.finding.findFirst({ where: { id: rec.findingId, engagement: { workspaceId } }, select: { impactArea: true } });
  return mapImpactAreaToSensitivity(finding?.impactArea);
}

/** Enforce the cash-safety gate using the current persisted M4/M5 states (see the module doc). */
export async function enforceCashSafetyForPromotion(
  recommendationId: string,
  workspaceId: string,
  injected?: CashDeps,
  now: Date = new Date()
): Promise<void> {
  const deps = injected ?? (await resolveDefaultDeps());
  const businesses = await deps.db.ownerBusiness.findMany({
    where: { workspaceId, isActive: true, isFixtureBusiness: false },
    select: { id: true },
  });
  const current = currentEvidenceWhere(now);
  const [perBusiness, sensitivity] = await Promise.all([
    Promise.all(businesses.map(async ({ id: businessId }) => {
      // The latest COMPLETED cycle of each half, as recorded — an amended Finance snapshot's cycle included
      // (never skipped for an older period's), judged by consultingBusinessEvidenceState.
      const [cashRaw, finRow, provisional] = (await Promise.all([
        deps.db.ownerCashflowCycle.findFirst({
          where: { workspaceId, businessId, ...current },
          orderBy: CURRENT_DIAGNOSIS_CYCLE_ORDER,
          // The whole snapshot: completeness of the cash position (and the re-projection of a pre-fix cycle) is judged from it.
          select: { cashflowState: true, generatedAt: true, snapshot: true },
        }),
        deps.db.ownerFinanceCycle.findFirst({
          where: { workspaceId, businessId, ...current },
          orderBy: CURRENT_DIAGNOSIS_CYCLE_ORDER,
          select: { survivalState: true, snapshot: { select: { periodEnd: true, supersededById: true } }, findings: { select: { code: true } } },
        }),
        loadProvisionalCashFinance(deps.db, { workspaceId, businessId }, now),
      ])) as [
        { cashflowState: string; generatedAt?: Date | null; snapshot?: ({ periodEnd: Date } & Record<string, unknown>) | null } | null,
        { survivalState: string; snapshot?: { periodEnd: Date; supersededById: string | null } | null; findings?: Array<{ code: string }> } | null,
        Awaited<ReturnType<typeof loadProvisionalCashFinance>>,
      ];
      // Same read-time projection and evidence facts as every other current surface (cycle-projection.ts).
      const cashRow = cashRaw ? projectCashflowCycleRow(cashRaw) : null;
      return consultingBusinessEvidenceState(
        cashRow ? { state: cashRow.cashflowState, snapshot: cashRow.snapshot ?? null, evidenceGap: cashFlowEvidenceGaps(cashRow).length > 0 } : null,
        finRow ? { state: finRow.survivalState, snapshot: finRow.snapshot ?? null, evidenceGap: financeEvidenceGaps(finRow.findings).length > 0 } : null,
        provisional,
        now.getTime()
      );
    })),
    resolveSensitivity(recommendationId, workspaceId, deps),
  ]);
  const state = consultingWorstCashState(perBusiness);
  // The pure gate takes the worse of its two inputs; the worst valid current state is both.
  assertCashSafetyForPromotion(state, state, sensitivity, recommendationId);
}

/** Backward-compatible guard: enforce only when the workspace opted in (default off). */
export async function enforceCashSafetyIfRequired(
  recommendationId: string,
  workspaceId: string,
  injected?: CashDeps
): Promise<void> {
  if (!(await isCashSafetyGateEnabled(workspaceId, injected))) return;
  await enforceCashSafetyForPromotion(recommendationId, workspaceId, injected);
}
