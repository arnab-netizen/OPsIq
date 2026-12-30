/**
 * Decisive-evidence version for governed Learning candidates.
 *
 * Promotion, admission and the eligibility reconciliation each decide from evidence they read BEFORE they take their locks. A decision is
 * only authoritative if that evidence is still exactly what the decision saw when it commits. This module gives all three one mechanism:
 *
 *   1. `decisiveEvidenceVersion(client, candidate)` is read FIRST, before any assessment. It is a SHA-256 over every row the governed
 *      assessment for the candidate's domain depends on (reviews; the approval, task and outcome records of the process chain; the proofs,
 *      quality events, attested facts and audit-trail extent of the process-execution domain; the verification, action, owner decision and
 *      finding of the finance domain). Because it is read before the assessments, any change after it is visible as a different version.
 *   2. `evidenceUnchangedUnderLock(tx, candidate, expected)` runs inside the commit transaction, AFTER the caller took the outcome and
 *      candidate locks. It share-locks the mutable decisive rows (a concurrent UPDATE of any of them now waits for this transaction and is
 *      ordered after it; one that already committed is read below), then re-reads the version with the transaction's own client and
 *      compares. Any difference means the evidence moved since the decision was assessed: the decision must be refused and retried.
 *
 * This is deliberately a refusal, never a repair: a changed version never proves the new evidence eligible, it only proves the old
 * assessment is no longer authoritative.
 *
 * Writers of evidence that is only ever INSERTED (or newly linked) cannot be blocked by a lock on an existing row, so each is ordered by a lock it
 * already shares with the decision: an attested fact takes the outcome row (attestOutcomeFact); a proof newly linked to the task takes the task row
 * (linkProofToProcessTask); complaint/rework events and audit-trail entries emit their audit event in the same transaction and therefore take the
 * workspace audit-chain lock the decision takes (process-execution domain only: the finance and API-intake assessments read none of them).
 */
import { createHash } from "node:crypto";
import type { PrismaClient } from "@/generated/prisma/client";
import { isApiIntakeFingerprint } from "@/services/controlled-learning-intake-identity";
import { lockAuditChain } from "@/infra/audit";
import { AUDIT_EVENTS } from "@/domain/constants/audit-events";

/** The module client, an independent client or a transaction client (a PrismaClient minus connection management). */
type Client = PrismaClient;

export interface EvidenceCandidate {
  id: string;
  workspaceId: string;
  businessId: string;
  metadata?: string | null;
  auditFingerprint?: string | null;
  sourceOwnerDecisionId: string;
  sourceActionId: string;
  sourceOutcomeId: string;
}
export type EvidenceDomain = "finance" | "api_intake" | "process_execution";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function metaOf(c: Pick<EvidenceCandidate, "metadata">): { domain?: string; outcomeId?: string; verificationId?: string } {
  try { return JSON.parse(c.metadata || "{}") as { domain?: string; outcomeId?: string; verificationId?: string }; } catch { return {}; }
}

/** The governed evidence path of the candidate, in the same precedence the live eligibility verdict uses; null when it has none. */
export function evidenceDomainOf(c: Pick<EvidenceCandidate, "metadata" | "auditFingerprint">): EvidenceDomain | null {
  const meta = metaOf(c);
  if (meta.domain === "finance") return "finance";
  if (isApiIntakeFingerprint(c.auditFingerprint)) return "api_intake";
  if (meta.domain === "process_execution") return "process_execution";
  return null;
}

interface RowIds { approvals: string[]; tasks: string[]; outcomes: string[]; proofs: string[]; verifications: string[]; actions: string[] }
const idOf = (r: unknown): string[] => (r && typeof (r as { id?: unknown }).id === "string" ? [(r as { id: string }).id] : []);

async function readEvidence(client: Client, c: EvidenceCandidate): Promise<{ domain: EvidenceDomain; rows: unknown; ids: RowIds } | null> {
  const domain = evidenceDomainOf(c);
  if (!domain) return null;
  const workspaceId = c.workspaceId;
  const ids: RowIds = { approvals: [], tasks: [], outcomes: [], proofs: [], verifications: [], actions: [] };
  // Every review of the candidate: a replacement, a rejection or a conflicted approval each change the version.
  const reviews = await client.controlledLearningReview.findMany({
    where: { workspaceId, candidateId: c.id }, orderBy: [{ reviewedAt: "asc" }, { createdAt: "asc" }, { id: "asc" }],
    select: { id: true, decision: true, reviewerId: true, reviewedAt: true, createdAt: true },
  });
  let rows: Record<string, unknown> = {};

  if (domain === "api_intake") {
    const refsOk = UUID.test(c.sourceOwnerDecisionId) && UUID.test(c.sourceActionId);   // anything else cannot name a record
    const [approval, task, outcome] = refsOk
      ? await Promise.all([
          client.ownerApprovalMemory.findFirst({ where: { id: c.sourceOwnerDecisionId, workspaceId } }),
          client.processExecutionTask.findFirst({ where: { id: c.sourceActionId, workspaceId } }),
          client.ownerActionOutcome.findFirst({ where: { id: c.sourceOutcomeId, workspaceId } }),
        ])
      : [null, null, null];
    // The submission record decides who may review independently: the earliest SUBMITTED/REJECTED entry names the submitter.
    const submitter = await client.controlledLearningCandidateAuditEntry.findFirst({
      where: { workspaceId, candidateId: c.id, action: { in: ["SUBMITTED", "REJECTED"] } }, orderBy: { timestamp: "asc" }, select: { id: true, action: true, actorId: true, timestamp: true },
    });
    ids.approvals = idOf(approval); ids.tasks = idOf(task); ids.outcomes = idOf(outcome);
    rows = { approval, task, outcome, submitter };
  } else if (domain === "process_execution") {
    const outcomeId = metaOf(c).outcomeId;
    const outcome = outcomeId ? await client.ownerActionOutcome.findFirst({ where: { id: outcomeId, workspaceId } }) : null;
    const task = outcome?.taskKey ? await client.processExecutionTask.findFirst({ where: { workspaceId, taskKey: outcome.taskKey } }) : null;
    const proofs = task ? await client.proof.findMany({ where: { workspaceId, processExecutionTaskId: task.id }, orderBy: { id: "asc" } }) : [];
    const events = proofs.length ? await client.operationalEvent.findMany({ where: { workspaceId, relatedProofId: { in: proofs.map((p) => p.id) } }, orderBy: { id: "asc" } }) : [];
    const facts = outcomeId ? await client.outcomeLearningFact.findMany({ where: { workspaceId, outcomeId }, orderBy: [{ createdAt: "asc" }, { id: "asc" }] }) : [];
    // The lifecycle trail the AI-mutation provenance is derived from: its extent changing is evidence changing.
    const trail = task && outcome
      ? await client.auditEvent.aggregate({
          where: { workspaceId, OR: [{ entityType: "process_execution_task", entityId: task.id }, { entityType: "owner_action_outcome", entityId: outcome.id }] },
          _count: { _all: true }, _max: { occurredAt: true },
        })
      : null;
    // AI-call ledger rows that name this task/outcome (the same filter the AI-mutation provenance reads).
    const aiLedger = task && outcome
      ? await client.auditEvent.aggregate({
          where: { workspaceId, eventName: AUDIT_EVENTS.AI_CALL_RECORDED, OR: [{ payload: { path: ["outcome_id"], equals: outcome.id } }, { payload: { path: ["action_id"], equals: task.id } }] },
          _count: { _all: true }, _max: { occurredAt: true },
        })
      : null;
    ids.outcomes = idOf(outcome); ids.tasks = idOf(task); ids.proofs = proofs.map((p) => p.id);
    rows = { outcome, task, proofs, events, facts, trail, aiLedger };
  } else {
    const verificationId = metaOf(c).verificationId;
    const verification = verificationId ? await client.ownerFinanceVerification.findFirst({ where: { id: verificationId, workspaceId } }) : null;
    const action = verification ? await client.ownerFinanceAction.findFirst({ where: { id: verification.actionId, workspaceId } }) : null;
    const decision = action ? await client.ownerDecisionRecord.findFirst({ where: { workspaceId, candidateSource: "domain_action", sourceId: action.id }, orderBy: { sequence: "desc" } }) : null;
    const finding = action?.findingId ? await client.ownerFinanceFinding.findFirst({ where: { id: action.findingId, workspaceId } }) : null;
    ids.verifications = idOf(verification); ids.actions = idOf(action);
    rows = { verification, action, decision, finding };
  }
  return { domain, rows: { reviews, ...rows }, ids };
}

const fingerprint = (domain: EvidenceDomain, rows: unknown): string =>
  createHash("sha256").update(JSON.stringify({ domain, rows }, (_k, v) => (typeof v === "bigint" ? v.toString() : v))).digest("hex");

/** Version of the candidate's decisive evidence as visible to `client` now; null when the candidate has no governed evidence path. Read it BEFORE assessing. */
export async function decisiveEvidenceVersion(client: Client, c: EvidenceCandidate): Promise<string | null> {
  const read = await readEvidence(client, c);
  return read ? fingerprint(read.domain, read.rows) : null;
}

type RawClient = { $queryRaw?: (q: TemplateStringsArray, ...v: unknown[]) => Promise<unknown> };

/** Share-locks the mutable decisive rows (fixed table order, ordered ids): a concurrent UPDATE of any of them waits for this transaction. */
async function lockRows(tx: RawClient, ids: RowIds): Promise<void> {
  if (typeof tx.$queryRaw !== "function") return;           // unit-test doubles may omit raw queries; the real client always has them
  if (ids.approvals.length) await tx.$queryRaw`SELECT id FROM owner_approval_memory WHERE id = ANY(${ids.approvals}::uuid[]) ORDER BY id FOR SHARE`;
  if (ids.tasks.length) await tx.$queryRaw`SELECT id FROM process_execution_tasks WHERE id = ANY(${ids.tasks}::uuid[]) ORDER BY id FOR SHARE`;
  if (ids.outcomes.length) await tx.$queryRaw`SELECT id FROM owner_action_outcomes WHERE id = ANY(${ids.outcomes}) ORDER BY id FOR SHARE`;
  if (ids.proofs.length) await tx.$queryRaw`SELECT id FROM proofs WHERE id = ANY(${ids.proofs}::uuid[]) ORDER BY id FOR SHARE`;
  if (ids.verifications.length) await tx.$queryRaw`SELECT id FROM owner_finance_verifications WHERE id = ANY(${ids.verifications}::uuid[]) ORDER BY id FOR SHARE`;
  if (ids.actions.length) await tx.$queryRaw`SELECT id FROM owner_finance_actions WHERE id = ANY(${ids.actions}::uuid[]) ORDER BY id FOR SHARE`;
}

/**
 * Inside the commit transaction, after the outcome and candidate locks are held: lock the decisive rows, re-read the version with the
 * transaction's own client and compare with the version the decision was assessed against. True only when nothing decisive changed.
 */
export async function evidenceUnchangedUnderLock(tx: Client, c: EvidenceCandidate, expected: string): Promise<boolean> {
  const discovered = await readEvidence(tx, c);
  if (!discovered) return false;
  await lockRows(tx as unknown as RawClient, discovered.ids);
  // The process-execution assessment also reads complaint/rework events and the audit trail. Their writers emit an audit event in the same
  // transaction as the event they write, and every audit write takes the workspace audit-chain lock: taking it here (after the row locks, the
  // order those writers use: rows first, then the chain) orders every such writer strictly before this read or after this commit.
  if (discovered.domain === "process_execution") await lockAuditChain(tx, c.workspaceId);
  const authoritative = await readEvidence(tx, c);        // read after the locks: committed changes are visible, later updates are blocked
  return !!authoritative && fingerprint(authoritative.domain, authoritative.rows) === expected;
}

export const EVIDENCE_CHANGED_VIOLATION = "The decisive evidence changed while this decision was being made (a review, record, proof or attested fact moved); the decision was refused - reassess and retry";
