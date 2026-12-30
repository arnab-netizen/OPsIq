import { db } from "@/lib/db";
import { Prisma } from "@/generated/prisma/client";
import { logger } from "@/infra/logger";
import type { AuditEventName } from "@/domain/constants/audit-events";
import { createHash } from "crypto";
import { v4 as uuidv4 } from "uuid";

export type Visibility = "internal" | "client_visible";

export interface AuditEventInput {
  eventName: AuditEventName;
  workspaceId?: string;
  actorId?: string;
  actorType?: string;
  entityType?: string;
  entityId?: string;
  payload?: Record<string, unknown>;
  correlationId?: string;
  visibility?: Visibility;
}

function computeEventHash(eventId: string, workspaceId: string, eventName: string, timestamp: Date): string {
  const hashInput = `${eventId}|${workspaceId}|${eventName}|${timestamp.toISOString()}`;
  return createHash("sha256").update(hashInput).digest("hex");
}

/**
 * Minimal Prisma-client surface used by emitAuditEvent. Both `db` and a
 * `$transaction` tx client satisfy this, so audit writes can participate in a
 * caller's transaction (AUDIT-01: atomic mutation + audit that rolls back together).
 */
export type AuditClient = Pick<Prisma.TransactionClient, "auditEvent">;

/**
 * Read-only, compile-time-typed accessor for AuditEvent. Use this instead of
 * reaching into `db.auditEvent` directly when a service needs to query audit
 * history — `db` (src/lib/db.ts) is exported as an untyped Proxy, so
 * `db.auditEvent.someMethod({ wrongField: ... })` compiles cleanly even when
 * the method is destructive or the field doesn't exist on the real schema.
 * This type has no delete/deleteMany/update/updateMany/upsert members, so a
 * future retention/cleanup-style mutation against governed audit history
 * cannot even be written through it, and every field reference used with it
 * is checked against Prisma's generated AuditEvent shape.
 *
 * Added for P0-04: a retention-cleanup path called
 * `db.auditEvent.deleteMany({ where: { createdAt: ... } })` — `createdAt`
 * does not exist on AuditEvent (only `occurredAt` does) — and the mistake
 * compiled cleanly because `db` is untyped. That delete path has been
 * removed entirely (see src/services/production/retention-cleanup.ts); this
 * accessor exists so the same class of mistake can't recur unnoticed.
 */
export type AuditEventReadOnlyClient = Pick<
  Prisma.TransactionClient["auditEvent"],
  "findFirst" | "findMany" | "findUnique" | "count"
>;

export function getAuditEventReadOnlyClient(): AuditEventReadOnlyClient {
  return (db as unknown as { auditEvent: AuditEventReadOnlyClient }).auditEvent;
}

/**
 * Administration V1 correction: a null/absent workspaceId USED to silently
 * no-op (the "fail-safe" this used to return a sentinel for) — meaning
 * BETA_REQUEST_CREATED, PLATFORM_*_CHANGED, and every other genuinely
 * pre-workspace/platform event never persisted an audit_event row at all.
 *
 * Investigated before changing this (see PR description): the existing
 * workspace-scoped hash chain has NO concurrency protection today — the
 * `findFirst`-then-`create` read-write below is not lock-protected, so two
 * concurrent writers to the SAME workspace can already fork it. Extending
 * that same unlocked chain-lookup pattern to a single GLOBAL null-workspace
 * chain would pool contention across every anonymous pre-account flow
 * platform-wide (far worse than one workspace's traffic) and would braid
 * together causally-unrelated events from unrelated actors into one
 * meaningless "chain."
 *
 * So pre-workspace events are instead persisted as durable, independently
 * timestamped, EXPLICITLY UNCHAINED rows: `workspaceId: null`,
 * `previousHash: null` always, no previous-event lookup at all (no shared
 * mutable pointer exists to race on, so the fork risk above cannot occur for
 * these rows). This makes NO hash-chain / tamper-evidence claim for these
 * events — they are ordinary durable audit rows, not a verified chain.
 * `verifyAuditChainIntegrity` is never called with a null workspaceId and
 * does not cover them (see its own doc comment). The pre-existing
 * concurrency gap in the workspace-scoped chain above is unrelated to this
 * fix and is tracked separately, not fixed by this change (see PR
 * description "known limitations" — a full audit-subsystem redesign is out
 * of scope for Administration V1).
 */
async function createUnchainedPlatformEvent(c: AuditClient, input: AuditEventInput): Promise<string> {
  const eventId = uuidv4();
  const event = await c.auditEvent.create({
    data: {
      id: eventId,
      workspaceId: null,
      eventName: input.eventName,
      actorId: input.actorId ?? null,
      actorType: input.actorType ?? "user",
      entityType: input.entityType ?? null,
      entityId: input.entityId ?? null,
      payload: input.payload
        ? (input.payload as Prisma.InputJsonValue)
        : Prisma.DbNull,
      correlationId: input.correlationId ?? null,
      visibility: input.visibility ?? "internal",
      previousHash: null,
    },
  });
  logger.info("Pre-workspace/platform audit event persisted (durable, explicitly unchained)", {
    eventName: input.eventName,
    entityType: input.entityType,
    entityId: input.entityId,
    auditEventId: event.id,
  });
  return event.id;
}

/** Optional raw-SQL surface present on a real Prisma client / interactive tx client. */
type LockCapable = { $executeRaw?: (q: TemplateStringsArray, ...v: unknown[]) => Promise<unknown> };

/**
 * One chained write. The caller guarantees `c` is a transaction (own or the
 * caller's) so the per-workspace advisory lock is held until commit/rollback:
 * lock -> read tail -> write is then atomic and concurrent writers to the same
 * workspace serialise instead of forking the chain. Fakes without raw SQL
 * (unit tests) skip the lock.
 */
/**
 * The per-workspace audit-chain advisory lock, held until the surrounding transaction ends. EVERY chained audit write takes it (below), and the
 * writers of governed evidence emit their audit event in the same transaction as the evidence they write, so a decision that takes this lock
 * is ordered against all of them: whatever they wrote is either committed (and read by the decision) or cannot commit until the decision has.
 */
export async function lockAuditChain(c: object, workspaceId: string): Promise<void> {
  const raw = (c as LockCapable).$executeRaw;
  if (typeof raw === "function") {
    await (c as unknown as { $executeRaw: (q: TemplateStringsArray, ...v: unknown[]) => Promise<unknown> })
      .$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${"audit-chain:" + workspaceId}, 0))`;
  }
}

async function writeChainedEvent(c: AuditClient, input: AuditEventInput, workspaceId: string): Promise<string> {
  await lockAuditChain(c, workspaceId);

  // Hash binds to the previous event's id, name and timestamp.
  const lastEvent = await c.auditEvent.findFirst({
    where: { workspaceId },
    orderBy: { occurredAt: "desc" },
    select: { id: true, previousHash: true, eventName: true, occurredAt: true },
  });

  // Strictly increasing occurredAt keeps chain order total (verification orders
  // by occurredAt); same-millisecond writers would otherwise tie.
  const now = new Date();
  const occurredAt =
    lastEvent && now.getTime() <= lastEvent.occurredAt.getTime()
      ? new Date(lastEvent.occurredAt.getTime() + 1)
      : now;

  const eventId = uuidv4();
  const event = await c.auditEvent.create({
    data: {
      id: eventId,
      workspaceId,
      eventName: input.eventName,
      actorId: input.actorId ?? null,
      actorType: input.actorType ?? "user",
      entityType: input.entityType ?? null,
      entityId: input.entityId ?? null,
      payload: input.payload
        ? (input.payload as Prisma.InputJsonValue)
        : Prisma.DbNull,
      correlationId: input.correlationId ?? null,
      visibility: input.visibility ?? "internal",
      occurredAt,
      previousHash: lastEvent
        ? computeEventHash(lastEvent.id, workspaceId, lastEvent.eventName, lastEvent.occurredAt)
        : null,
    },
  });

  logger.info("Audit event emitted with hash chain", {
    eventName: input.eventName,
    entityType: input.entityType,
    entityId: input.entityId,
    auditEventId: event.id,
    hashChainLinked: !!lastEvent,
  });

  return event.id;
}

export async function emitAuditEvent(
  input: AuditEventInput,
  client?: AuditClient,
): Promise<string> {
  // Typed explicitly so every `c.auditEvent.*` call is checked against Prisma's
  // generated AuditEvent shape (db.ts's `db` export is an untyped Proxy).
  const c: AuditClient = client ?? (db as unknown as AuditClient);
  if (!input.workspaceId) {
    return createUnchainedPlatformEvent(c, input);
  }
  const workspaceId = input.workspaceId;
  if (!client) {
    // No caller transaction: open one so lock + read + write are atomic.
    const d = db as unknown as { $transaction?: <T>(fn: (tx: AuditClient) => Promise<T>) => Promise<T> };
    if (typeof d.$transaction === "function") {
      return d.$transaction((tx) => writeChainedEvent(tx, input, workspaceId));
    }
  }
  return writeChainedEvent(c, input, workspaceId);
}

/**
 * `workspaceId` is REQUIRED and explicit, not optional — a caller must
 * choose one of two distinct query modes, never get both silently merged:
 *   - a real workspace id: the normal, hash-chained, workspace-scoped query.
 *   - `null`: pre-workspace/platform events only (see
 *     createUnchainedPlatformEvent's doc comment) — these carry no chain, so
 *     `queryAuditEvents(null, ...)` results should never be presented to a
 *     reader as tamper-evident/verified, only as durable records.
 */
export async function queryAuditEvents(filter: {
  workspaceId: string | null;
  entityType?: string;
  entityId?: string;
  eventName?: string;
  actorId?: string;
  from?: Date;
  to?: Date;
  visibility?: Visibility;
  limit?: number;
  offset?: number;
}) {
  return db.auditEvent.findMany({
    where: {
      workspaceId: filter.workspaceId,
      ...(filter.entityType && { entityType: filter.entityType }),
      ...(filter.entityId && { entityId: filter.entityId }),
      ...(filter.eventName && { eventName: filter.eventName }),
      ...(filter.actorId && { actorId: filter.actorId }),
      ...(filter.visibility && { visibility: filter.visibility }),
      ...(filter.from || filter.to
        ? {
            occurredAt: {
              ...(filter.from && { gte: filter.from }),
              ...(filter.to && { lte: filter.to }),
            },
          }
        : {}),
    },
    orderBy: { occurredAt: "desc" },
    take: Math.min(filter.limit ?? 50, 100),
    skip: filter.offset ?? 0,
  });
}

/**
 * Verifies the hash chain for ONE workspace's scoped events only. Never call
 * this with a null/pre-workspace scope: those events are deliberately
 * unchained (no previousHash chain exists for them to verify) — see
 * createUnchainedPlatformEvent's doc comment in this file. `workspaceId`
 * here is intentionally required as a non-null `string`, not widened
 * alongside queryAuditEvents, to keep that constraint enforced at the type
 * level.
 */
export type AuditChainDeficiencyKind = "UNLINKED" | "BROKEN_LINK";
export interface AuditChainDeficiency {
  index: number;
  eventId: string;
  eventName: string;
  occurredAt: Date;
  /** UNLINKED: previousHash is null (written by a path that bypassed the chain, e.g. a legacy direct writer). BROKEN_LINK: previousHash is set but does not match the preceding event (tamper, deletion or fork). */
  kind: AuditChainDeficiencyKind;
}
export interface AuditChainVerification {
  isValid: boolean;
  /** Index of the first deficiency (kept for existing callers). */
  tamperedAt?: number;
  eventsChecked: number;
  deficiencies: AuditChainDeficiency[];
  unlinked: number;
  broken: number;
  /** occurredAt of the last deficiency; every link after it verified. Null when there is none. Historical rows are never rewritten to move it. */
  verifiedContinuousSince: Date | null;
  /** The newest event is not covered by a successor, so deletion of trailing events is not detectable. */
  trailingEventUnverifiable: boolean;
  /** Link value the next event will carry. Record it externally to detect later tail truncation. */
  headLink: string | null;
  /** Present only when an anchor was supplied. */
  anchorStatus?: "CURRENT_HEAD" | "IN_CHAIN" | "MISSING";
}

export async function verifyAuditChainIntegrity(
  workspaceId: string,
  opts: { since?: Date; anchor?: string } = {}
): Promise<AuditChainVerification> {
  const events = await db.auditEvent.findMany({
    where: {
      workspaceId,
      ...(opts.since ? { occurredAt: { gte: opts.since } } : {}),
    },
    orderBy: [{ occurredAt: "asc" }, { id: "asc" }],
    select: { id: true, previousHash: true, eventName: true, occurredAt: true },
  });

  const deficiencies: AuditChainDeficiency[] = [];
  for (let i = 1; i < events.length; i++) {
    const cur = events[i];
    const prev = events[i - 1];
    const expected = computeEventHash(prev.id, workspaceId, prev.eventName, prev.occurredAt);
    if (cur.previousHash === expected) continue;
    deficiencies.push({
      index: i,
      eventId: cur.id,
      eventName: cur.eventName,
      occurredAt: cur.occurredAt,
      kind: cur.previousHash === null ? "UNLINKED" : "BROKEN_LINK",
    });
  }

  const tail = events[events.length - 1];
  const headLink = tail ? computeEventHash(tail.id, workspaceId, tail.eventName, tail.occurredAt) : null;
  return {
    isValid: deficiencies.length === 0,
    tamperedAt: deficiencies[0]?.index,
    eventsChecked: Math.max(0, events.length - 1),
    deficiencies,
    unlinked: deficiencies.filter((d) => d.kind === "UNLINKED").length,
    broken: deficiencies.filter((d) => d.kind === "BROKEN_LINK").length,
    verifiedContinuousSince: deficiencies.length ? deficiencies[deficiencies.length - 1].occurredAt : null,
    trailingEventUnverifiable: events.length > 0,
    headLink,
    anchorStatus: opts.anchor === undefined ? undefined
      : opts.anchor === headLink ? "CURRENT_HEAD"
        : events.some((e: { previousHash: string | null }) => e.previousHash === opts.anchor) ? "IN_CHAIN" : "MISSING",
  };
}
