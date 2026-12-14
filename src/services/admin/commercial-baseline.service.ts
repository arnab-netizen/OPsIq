/**
 * Genuine-external commercial baseline (read) and verified-provenance classification (append-only write).
 * Provenance lives in the existing audit ledger (platform-level, unchained, never tenant-visible); no account is
 * altered, deleted or re-labelled, so test records and audit history are preserved. Unclassified = excluded.
 */
import { db } from "@/lib/db";
import { emitAuditEvent, getAuditEventReadOnlyClient } from "@/infra/audit";
import { AUDIT_EVENTS } from "@/domain/constants/audit-events";
import { NotFoundError } from "@/infra/errors";
import { maskEmail } from "@/services/beta-cohort/cohort-evidence.service";
import {
  ACCOUNT_PROVENANCE_CLASSES, buildCommercialBaseline, type AccountProvenanceClass, type ClassifyAccountInput,
  type CommercialBaseline,
} from "@/domain/admin/commercial-baseline";

const MAX_ROWS = 20_000;
const isClass = (v: unknown): v is AccountProvenanceClass => typeof v === "string" && (ACCOUNT_PROVENANCE_CLASSES as readonly string[]).includes(v);

async function latestClassifications(userIds: string[]): Promise<Map<string, AccountProvenanceClass>> {
  const map = new Map<string, AccountProvenanceClass>();
  if (userIds.length === 0) return map;
  const rows = await getAuditEventReadOnlyClient().findMany({
    where: { eventName: AUDIT_EVENTS.ACCOUNT_PROVENANCE_CLASSIFIED, workspaceId: null, entityId: { in: userIds } },
    orderBy: { occurredAt: "desc" },
    select: { entityId: true, payload: true },
    take: MAX_ROWS,
  });
  for (const r of rows as Array<{ entityId: string | null; payload: unknown }>) {
    if (!r.entityId || map.has(r.entityId)) continue; // newest first: first seen wins
    const c = (r.payload as { classification?: unknown } | null)?.classification;
    if (isClass(c)) map.set(r.entityId, c);
  }
  return map;
}

export async function classifyAccountProvenance(input: ClassifyAccountInput, actorId: string): Promise<{ replayed: boolean }> {
  const user = await db.user.findUnique({ where: { id: input.userId }, select: { id: true } });
  if (!user) throw new NotFoundError("Account", input.userId);
  const current = (await latestClassifications([input.userId])).get(input.userId);
  if (current === input.classification) return { replayed: true };
  await emitAuditEvent({
    eventName: AUDIT_EVENTS.ACCOUNT_PROVENANCE_CLASSIFIED,
    actorId,
    entityType: "user",
    entityId: input.userId,
    payload: { classification: input.classification, basis: input.basis, previous: current ?? null },
    visibility: "internal",
  });
  return { replayed: false };
}

export interface CommercialBaselineView extends CommercialBaseline {
  asOf: string;
  accounts: Array<{ userId: string; emailHint: string; createdAt: string; classification: AccountProvenanceClass | "UNCLASSIFIED"; businesses: number; sessions: number }>;
}

export async function getCommercialBaselineView(now: Date = new Date()): Promise<CommercialBaselineView> {
  const users = await db.user.findMany({
    select: { id: true, email: true, createdAt: true, workspaceMemberships: { select: { workspaceId: true } } },
    orderBy: { createdAt: "asc" },
    take: MAX_ROWS,
  });
  const ids = users.map((u: { id: string }) => u.id);
  const classes = await latestClassifications(ids);
  const sessions: Array<{ userId: string; createdAt: Date }> = ids.length
    ? await db.session.findMany({ where: { userId: { in: ids } }, select: { userId: true, createdAt: true }, take: MAX_ROWS })
    : [];
  const daysByUser = new Map<string, Set<string>>();
  for (const s of sessions) {
    const set = daysByUser.get(s.userId) ?? new Set<string>();
    set.add(s.createdAt.toISOString().slice(0, 10));
    daysByUser.set(s.userId, set);
  }

  const accounts = users.map((u: { id: string; createdAt: Date; workspaceMemberships: Array<{ workspaceId: string }> }) => ({
    userId: u.id,
    classification: classes.get(u.id),
    createdAt: u.createdAt,
    workspaceIds: u.workspaceMemberships.map((m) => m.workspaceId),
    sessionDays: [...(daysByUser.get(u.id) ?? [])],
  }));
  const externalWs = [...new Set(accounts.filter((a: { classification?: string }) => a.classification === "EXTERNAL_CONFIRMED").flatMap((a: { workspaceIds: string[] }) => a.workspaceIds))] as string[];

  const diagnosedRows = externalWs.length
    ? await getAuditEventReadOnlyClient().findMany({
        where: { eventName: AUDIT_EVENTS.PRODUCT_FIRST_DIAGNOSIS_COMPLETED, workspaceId: { in: externalWs } },
        distinct: ["workspaceId"], select: { workspaceId: true }, take: MAX_ROWS,
      })
    : [];
  const payingRows: Array<{ billingAccount: { workspaceId: string } }> = externalWs.length
    ? await db.subscription.findMany({ where: { status: "active", billingAccount: { workspaceId: { in: externalWs } } }, select: { billingAccount: { select: { workspaceId: true } } } })
    : [];

  const emails = new Set(users.map((u: { email: string }) => u.email.toLowerCase()));
  const requests: Array<{ email: string; status: string; qualification: unknown }> = await db.betaRequest.findMany({
    select: { email: true, status: true, qualification: true }, take: MAX_ROWS,
  });
  const qualifiedProspectCount = requests.filter((r) => (r.status === "REQUESTED" || r.status === "INVITED") && r.qualification != null && !emails.has(r.email.toLowerCase())).length;

  const baseline = buildCommercialBaseline({
    accounts,
    diagnosedWorkspaceIds: new Set((diagnosedRows as Array<{ workspaceId: string | null }>).map((r) => r.workspaceId).filter((v): v is string => Boolean(v))),
    payingWorkspaceIds: new Set(payingRows.map((r) => r.billingAccount.workspaceId)),
    qualifiedProspectCount,
    now,
  });
  return {
    ...baseline,
    asOf: now.toISOString(),
    accounts: users.map((u: { id: string; email: string; createdAt: Date; workspaceMemberships: unknown[] }) => ({
      userId: u.id, emailHint: maskEmail(u.email), createdAt: u.createdAt.toISOString(), classification: classes.get(u.id) ?? "UNCLASSIFIED",
      businesses: u.workspaceMemberships.length, sessions: daysByUser.get(u.id)?.size ?? 0,
    })),
  };
}
