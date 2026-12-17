/**
 * Opt-in consolidated in-app daily briefing (G2, owner decision 2026-12-16). Owners opt in (default OFF); the
 * scheduler then raises at most ONE in-app `briefing` alert per opted-in owner per day, built from the existing
 * canonical signals (owner priority cards, risk register, pending approvals, blocked work, compliance, overdue
 * outcome alerts). Reuses the shared Alert service (idempotent key per user+day, audited as the scheduler system
 * actor); an empty briefing is never raised, and the previous day's open briefing is resolved so briefings never pile
 * up. No new notification engine; email/push/external delivery stay separately controlled and are not triggered.
 */
import { z } from "zod";
import { db } from "@/lib/db";
import { logger } from "@/infra/logger";
import type { PrismaClient, Prisma } from "@/generated/prisma/client";
import { emitAuditEvent } from "@/infra/audit";
import { AUDIT_EVENTS } from "@/domain/constants/audit-events";
import { SCHEDULER_SYSTEM_ACTOR, toAuditActor } from "@/domain/owner-budget/system-actor";
import { buildDailyBrief, type DailyBriefInput, type DailyBrief } from "@/domain/owner-mode/daily-brief";
import { getOwnerCommandPriorities } from "@/services/owner-mode/owner-command-priorities.service";
import { raiseIdempotentAlert, resolveIdempotentAlerts, type IdempotentAlertOutcome } from "@/services/alerts/alert-service";

export const DAILY_BRIEF_ALERT_PREFIX = "daily_brief_";
export const dailyBriefAlertKey = (userId: string, day: string): string => `${DAILY_BRIEF_ALERT_PREFIX}${userId}_${day}`;
const MAX_BUSINESSES = 3;
const MAX_RECIPIENTS_PER_SCAN = 100;
const OBLIGATION_HORIZON_DAYS = 14;
const DAY_MS = 86_400_000;

export const DailyBriefPreferenceSchema = z.object({ enabled: z.boolean() }).strict();

export async function getDailyBriefPreference(workspaceId: string, userId: string): Promise<{ enabled: boolean }> {
  const row = await db.ownerDailyBriefPreference.findUnique({ where: { workspaceId_userId: { workspaceId, userId } }, select: { enabled: true } });
  return { enabled: row?.enabled === true };
}

/** Idempotent upsert; audited only when the stored value actually changes. */
export async function setDailyBriefPreference(input: { workspaceId: string; userId: string; enabled: boolean }): Promise<{ enabled: boolean; changed: boolean }> {
  const { workspaceId, userId, enabled } = input;
  return db.$transaction(async (tx: Prisma.TransactionClient) => {
    const existing = await tx.ownerDailyBriefPreference.findUnique({ where: { workspaceId_userId: { workspaceId, userId } }, select: { enabled: true } });
    if ((existing?.enabled ?? false) === enabled && existing) return { enabled, changed: false };
    if (!existing && !enabled) return { enabled, changed: false };
    await tx.ownerDailyBriefPreference.upsert({
      where: { workspaceId_userId: { workspaceId, userId } },
      create: { workspaceId, userId, enabled },
      update: { enabled },
    });
    await emitAuditEvent({
      workspaceId, actorId: userId, actorType: "user", eventName: AUDIT_EVENTS.OWNER_DAILY_BRIEF_PREFERENCE_SET,
      entityType: "owner_daily_brief_preference", entityId: userId, payload: { enabled }, visibility: "internal",
    }, tx);
    return { enabled, changed: true };
  });
}

async function gatherBriefInput(workspaceId: string, now: Date): Promise<DailyBriefInput> {
  const businesses: Array<{ id: string }> = await db.ownerBusiness.findMany({
    where: { workspaceId, isFixtureBusiness: false }, select: { id: true }, orderBy: { createdAt: "asc" }, take: MAX_BUSINESSES,
  });
  const businessIds = businesses.map((b) => b.id);
  const fixtureBusinesses: Array<{ id: string }> = await db.ownerBusiness.findMany({ where: { workspaceId, isFixtureBusiness: true }, select: { id: true } });
  const fixtureIds = fixtureBusinesses.map((b) => b.id);
  const notFixture = fixtureIds.length > 0 ? { businessId: { notIn: fixtureIds } } : {};
  const horizon = new Date(now.getTime() + OBLIGATION_HORIZON_DAYS * DAY_MS);

  // Critical conditions: canonical priority cards at critical severity, plus open high-severity non-financial risks.
  const criticalItems: string[] = [];
  for (const businessId of businessIds) {
    try {
      const prio = await getOwnerCommandPriorities({ db: db as unknown as PrismaClient, workspaceId, businessId, now });
      for (const c of prio.cards) if (c.severity === "critical") criticalItems.push(c.whatIsWrong);
    } catch (error) {
      logger.warn("Daily brief: priority cards unavailable for a business", { workspaceId, error: error instanceof Error ? error.name : "unknown" });
    }
  }
  const openRisk = { workspaceId, isFixtureRecord: false, status: { in: ["IDENTIFIED", "MITIGATING"] } };
  const [critRisks, finRisks, pending, blocked, obligations, overdue]: [
    Array<{ title: string }>, Array<{ title: string }>, number, Array<{ ownerVisibleSummary: string }>, Array<{ name: string }>, number,
  ] = await Promise.all([
    db.businessRiskEntry.findMany({ where: { ...openRisk, category: { not: "FINANCIAL" }, severity: { gte: 70 } }, select: { title: true }, orderBy: { severity: "desc" }, take: MAX_BUSINESSES + 5 }),
    db.businessRiskEntry.findMany({ where: { ...openRisk, category: "FINANCIAL", severity: { gte: 40 } }, select: { title: true }, orderBy: { severity: "desc" }, take: 10 }),
    db.ownerApprovalRequest.count({ where: { workspaceId, status: "PENDING", ...notFixture } }),
    db.processExecutionTask.findMany({ where: { workspaceId, isFixtureRecord: false, status: { in: ["BLOCKED", "NEEDS_DATA"] } }, select: { ownerVisibleSummary: true }, orderBy: { priorityRank: "asc" }, take: 10 }),
    db.ownerComplianceItem.findMany({ where: { workspaceId, status: { in: ["active", "evidence_pending", "review_pending"] }, expiresAt: { gte: now, lte: horizon } }, select: { name: true }, orderBy: { expiresAt: "asc" }, take: 10 }),
    db.alert.count({ where: { workspaceId, resolvedAt: null, idempotencyKey: { startsWith: "outcome_overdue_" }, NOT: { idempotencyKey: { startsWith: "outcome_overdue_esc_" } } } }),
  ]);
  const critical = [...criticalItems, ...critRisks.map((r) => r.title)];
  return {
    criticalConditions: { count: critical.length, items: critical },
    pendingDecisions: { count: pending, items: pending > 0 ? [`${pending} approval request(s) awaiting your decision`] : [] },
    blockedWork: { count: blocked.length, items: blocked.map((t) => t.ownerVisibleSummary) },
    financialRisks: { count: finRisks.length, items: finRisks.map((r) => r.title) },
    upcomingObligations: { count: obligations.length, items: obligations.map((o) => o.name) },
    overdueOutcomes: { count: overdue, items: overdue > 0 ? [`${overdue} completed action(s) with no recorded outcome`] : [] },
  };
}

export interface DailyBriefScanResult { recipients: number; created: number; alreadyRaised: number; skippedEmpty: number; resolvedPrior: number; failed: number }

/** Scheduler entry: one workspace, every opted-in active owner. Idempotent per user+UTC day. */
export async function raiseDailyBriefsForWorkspace(workspaceId: string, now: Date = new Date()): Promise<DailyBriefScanResult> {
  const result: DailyBriefScanResult = { recipients: 0, created: 0, alreadyRaised: 0, skippedEmpty: 0, resolvedPrior: 0, failed: 0 };
  const optedIn: Array<{ userId: string }> = await db.ownerDailyBriefPreference.findMany({
    where: { workspaceId, enabled: true }, select: { userId: true }, orderBy: { createdAt: "asc" }, take: MAX_RECIPIENTS_PER_SCAN,
  });
  if (optedIn.length === 0) return result;
  // Only active workspace owners receive it (a preference never outlives the membership).
  const owners: Array<{ userId: string }> = await db.workspaceMembership.findMany({
    where: { workspaceId, role: "owner", isActive: true, removedAt: null, userId: { in: optedIn.map((o) => o.userId) } }, select: { userId: true },
  });
  if (owners.length === 0) return result;
  const day = now.toISOString().slice(0, 10);
  const brief: DailyBrief = buildDailyBrief(await gatherBriefInput(workspaceId, now));
  const actor = toAuditActor(SCHEDULER_SYSTEM_ACTOR);
  for (const { userId } of owners) {
    result.recipients++;
    try {
      if (brief.isEmpty) { result.skippedEmpty++; continue; }
      // One briefing per user per day, even if the owner already read/resolved it (never re-raised: fatigue).
      if (await db.alert.findFirst({ where: { workspaceId, userId, idempotencyKey: dailyBriefAlertKey(userId, day) }, select: { id: true } })) { result.alreadyRaised++; continue; }
      const { outcome }: { outcome: IdempotentAlertOutcome } = await db.$transaction(async (tx: Prisma.TransactionClient) => {
        const raised = await raiseIdempotentAlert(tx, {
          workspaceId, userId, type: "briefing", channel: "in_app", severity: brief.severity, message: brief.message,
          entityType: "OwnerDailyBrief", idempotencyKey: dailyBriefAlertKey(userId, day), auditActor: actor,
        }, now);
        // Yesterday's (and older) open briefings are superseded, so briefings never accumulate.
        const prior: Array<{ idempotencyKey: string | null }> = await tx.alert.findMany({
          where: { workspaceId, userId, resolvedAt: null, idempotencyKey: { startsWith: `${DAILY_BRIEF_ALERT_PREFIX}${userId}_`, not: dailyBriefAlertKey(userId, day) } },
          select: { idempotencyKey: true }, take: 100,
        });
        if (prior.length > 0) {
          result.resolvedPrior += await resolveIdempotentAlerts(tx, { workspaceId, idempotencyKeys: prior.map((p) => String(p.idempotencyKey)), auditActor: actor, reason: "superseded_by_new_briefing" }, now);
        }
        return raised;
      });
      if (outcome === "already_active") result.alreadyRaised++; else result.created++;
    } catch (error) {
      result.failed++;
      logger.warn("Daily briefing could not be raised", { workspaceId, error: error instanceof Error ? error.name : "unknown" });
    }
  }
  return result;
}
