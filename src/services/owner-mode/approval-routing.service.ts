/**
 * Hierarchical approval routing and bounded delegation of approval authority. No second approval engine: this is the
 * eligibility gate makeDecision() evaluates INSIDE its transaction for the existing OwnerApprovalRequest.
 *
 * Fail closed: a missing, inactive, suspended or offboarded membership is never eligible. The reporting line only decides
 * WHO MAY BE ASKED; it never grants permission by itself. A non-owner may decide only with an explicit, owner-issued grant
 * stored on their membership (authorityLimits.approvalGrant) that names the domain (and optionally the business), has not
 * expired, and only for a delegable (routine) domain, only for a requester below them in the reporting line, never their own
 * request. Financial, strategic, safety, legal and unclassified domains are owner-reserved (non-delegable). Revocation =
 * clearing the grant, removing the reporting line, or ending the membership; absence escalation = an ended manager is
 * skipped, so the next level up (if granted) may decide. Authority is read from stored memberships only; never from the
 * request body, an AI output or a caller-supplied role.
 * Money: a delegated approver may decide a request only when the action's financial exposure is AUTHORITATIVE (the server-recorded
 * costEstimate of its canonical execution task, equal to the declared amount) and within the owner-issued grant ceiling.
 * Risk tiers are not modelled; those domains stay owner-reserved.
 */
import { db } from "@/lib/db";
import { exposureCentsFromCostEstimate } from "@/domain/owner-mode/approval-execution-binding";
import { BadRequestError } from "@/infra/errors";
import { AUDIT_EVENTS } from "@/domain/constants/audit-events";
import { emitAuditEvent } from "@/infra/audit";
import { Prisma } from "@/generated/prisma/client";

/** Domains an owner-issued grant may cover. Everything else is owner-reserved. */
export const DELEGABLE_APPROVAL_DOMAINS: ReadonlySet<string> = new Set(["OPERATIONS", "STAFF_SCHEDULING", "PROCESS", "INVENTORY_ROUTINE", "CUSTOMER_SERVICE"]);

export interface ApprovalGrant { domains: string[]; businessId: string | null; expiresAt: string; maxAmountCents: number }
export type ApproverVerdict = { eligible: true; basis: "owner" | "granted_supervisor" } | { eligible: false; reason: string };
type Client = Pick<Prisma.TransactionClient, "workspaceMembership" | "ownerActionAssignment" | "processExecutionTask" | "ownerFinanceAction" | "ownerBudgetAction" | "ownerBusiness"> & Partial<Pick<Prisma.TransactionClient, "$queryRaw">>;

export function readApprovalGrant(limits: unknown): ApprovalGrant | null {
  const g = (limits as { approvalGrant?: unknown } | null)?.approvalGrant as Partial<ApprovalGrant> | undefined;
  if (!g || !Array.isArray(g.domains) || typeof g.expiresAt !== "string") return null;
  return { domains: g.domains.map(String), businessId: typeof g.businessId === "string" ? g.businessId : null, expiresAt: g.expiresAt, maxAmountCents: Number.isSafeInteger(g.maxAmountCents) && (g.maxAmountCents as number) > 0 ? (g.maxAmountCents as number) : 0 };
}


const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Trusted server-side facts that establish a request is a ROUTINE, UNCHANGED action with an AUTHORITATIVE exposure (returned in minor units).
 * Nothing here comes from the requester: the caller-declared amount (even zero) and the assignment's domain label alone never
 * suffice, because a live assignment in a delegable domain may still involve money. All of these must hold, else the owner decides:
 *  - the latest assignment for (workspace, business, actionId) exists, carries the delegable domain the request names, and was not
 *    modified after the request was made (reassignment / domain / scope change => owner);
 *  - the canonical execution backbone holds a ProcessExecutionTask with that taskKey for the same business with a RECORDED, valid
 *    costEstimate (unknown/null is NOT zero) whose approvalLevel is neither owner-required nor never-auto; that estimate is the
 *    authoritative exposure the caller's ceiling is applied to;
 *  - no finance or budget action record exists under the same id.
 * Closure: authoritative per-action exposure and approval-to-execution binding (restrictions register, objective section 7).
 */
export async function establishAuthoritativeRoutineExposure(
  client: Client,
  i: { workspaceId: string; businessId: string | null; actionId: string | null; actionDomain: string | null; requestCreatedAt: Date | string | null },
): Promise<bigint | null> {
  if (!i.actionId || !i.businessId || !i.actionDomain || !i.requestCreatedAt) return null;
  const domain = i.actionDomain.toUpperCase();
  if (!DELEGABLE_APPROVAL_DOMAINS.has(domain)) return null;
  if (client.$queryRaw) await client.$queryRaw(Prisma.sql`SELECT id FROM owner_action_assignments WHERE workspace_id = ${i.workspaceId}::uuid AND business_id = ${i.businessId}::uuid AND action_id = ${i.actionId} FOR SHARE`);
  const a = await client.ownerActionAssignment.findFirst({ where: { workspaceId: i.workspaceId, businessId: i.businessId, actionId: i.actionId }, orderBy: { createdAt: "desc" }, select: { actionDomain: true, updatedAt: true } });
  if (!a || a.actionDomain.toUpperCase() !== domain || new Date(a.updatedAt).getTime() > new Date(i.requestCreatedAt).getTime()) return null;
  // Share-lock the task row the exposure facts come from: a concurrent cost/approval-level change waits for this decision to commit
  // (row-level only; no table lock). Finance/budget records need no lock: their ids are server-generated UUIDs, so a record can never
  // later appear under an id an existing request already carries, and governed records are never deleted.
  if (client.$queryRaw) await client.$queryRaw(Prisma.sql`SELECT id FROM process_execution_tasks WHERE workspace_id = ${i.workspaceId}::uuid AND business_id = ${i.businessId}::uuid AND task_key = ${i.actionId} FOR SHARE`);
  const t = await client.processExecutionTask.findFirst({ where: { workspaceId: i.workspaceId, businessId: i.businessId, taskKey: i.actionId }, select: { costEstimate: true, approvalLevel: true } });
  if (!t || t.costEstimate == null || t.approvalLevel === "OWNER_APPROVAL_REQUIRED" || t.approvalLevel === "NEVER_AUTO") return null;
  let exposure: bigint | null;
  try { exposure = exposureCentsFromCostEstimate(t.costEstimate); } catch { return null; }
  if (exposure === null) return null;
  if (UUID_RE.test(i.actionId)) {
    const [fin, bud] = await Promise.all([
      client.ownerFinanceAction.findFirst({ where: { id: i.actionId, workspaceId: i.workspaceId }, select: { id: true } }),
      client.ownerBudgetAction.findFirst({ where: { id: i.actionId, workspaceId: i.workspaceId }, select: { id: true } }),
    ]);
    if (fin || bud) return null;
  }
  return exposure;
}

export async function resolveApproverEligibility(
  input: { workspaceId: string; actorId: string; requesterId: string; actionDomain: string | null; businessId: string | null; amountCents?: bigint | number | null; actionId?: string | null; requestCreatedAt?: Date | string | null; now?: Date; /** Execution-time revalidation: the CURRENT authoritative exposure read from the canonical row by the caller; replaces the decision-time establishment (the assignment-unchanged check does not apply after a decision). */ knownExposureCents?: bigint | null; /** Inside a transaction: share-lock the workspace memberships first so a concurrent revoke/suspension/reporting-line change cannot commit between this check and the caller's commit. */ lockMemberships?: boolean },
  client: Client = db,
): Promise<ApproverVerdict> {
  if (input.lockMemberships && client.$queryRaw) await client.$queryRaw(Prisma.sql`SELECT id FROM workspace_memberships WHERE workspace_id = ${input.workspaceId}::uuid FOR SHARE`);
  const members = (await client.workspaceMembership.findMany({ where: { workspaceId: input.workspaceId }, select: { userId: true, role: true, isActive: true, suspendedAt: true, offboardedAt: true, managerId: true, authorityLimits: true } })) as Array<{ userId: string; role: string; isActive: boolean; suspendedAt: Date | null; offboardedAt: Date | null; managerId: string | null; authorityLimits: unknown }>;
  const live = (m: { isActive: boolean; suspendedAt: Date | null; offboardedAt: Date | null }) => m.isActive && !m.suspendedAt && !m.offboardedAt;
  const actor = members.find((m) => m.userId === input.actorId);
  if (!actor || !live(actor)) return { eligible: false, reason: "Not an active member of this workspace." };
  if (actor.role === "owner") return { eligible: true, basis: "owner" };
  if (input.actorId === input.requesterId) return { eligible: false, reason: "A requester cannot approve their own request." };
  const domain = input.actionDomain?.toUpperCase() ?? null;
  if (!domain || !DELEGABLE_APPROVAL_DOMAINS.has(domain)) return { eligible: false, reason: "This decision is reserved to the owner." };
  const grant = readApprovalGrant(actor.authorityLimits);
  const now = input.now ?? new Date();
  if (!grant || !grant.domains.map((d) => d.toUpperCase()).includes(domain)) return { eligible: false, reason: "No approval authority has been granted for this kind of decision." };
  const expiry = Date.parse(grant.expiresAt);
  if (!Number.isFinite(expiry) || expiry <= now.getTime()) return { eligible: false, reason: "The approval authority has expired." };
  if (grant.businessId && grant.businessId !== input.businessId) return { eligible: false, reason: "The approval authority does not cover this business." };
  // Financial exposure is AUTHORITATIVE only when it comes from the server-recorded costEstimate of the canonical execution task (never from the
  // requester). The requester's declared amount must agree with it exactly; the owner-issued grant ceiling (maxAmountCents, default 0) then caps
  // what a delegated approver may decide. Unknown or unestablishable exposure, a mismatch, or an amount above the ceiling is owner-reserved.
  if (input.amountCents == null) return { eligible: false, reason: "The financial exposure was not declared; the owner must decide." };
  const exposure = input.knownExposureCents !== undefined ? input.knownExposureCents : await establishAuthoritativeRoutineExposure(client, { workspaceId: input.workspaceId, businessId: input.businessId, actionId: input.actionId ?? null, actionDomain: input.actionDomain, requestCreatedAt: input.requestCreatedAt ?? null });
  if (exposure === null) return { eligible: false, reason: "The financial exposure of this action cannot be established; the owner must decide." };
  if (BigInt(input.amountCents) !== exposure) return { eligible: false, reason: "The declared amount does not match the action's recorded exposure; the owner must decide." };
  if (exposure > BigInt(grant.maxAmountCents)) return { eligible: false, reason: "The financial exposure exceeds this approver's ceiling; the owner must decide." };
  // Currency: a ceiling is a bare number with no currency. An unscoped grant (all businesses) is only comparable to an exposure when every active
  // business in the workspace reports in one currency; with mixed currencies the amounts are incomparable, so the owner decides (fail closed).
  if (!grant.businessId && exposure > BigInt(0)) {
    const currencies = await client.ownerBusiness.findMany({ where: { workspaceId: input.workspaceId, isActive: true }, select: { currency: true }, distinct: ["currency"] });
    if (currencies.length > 1) return { eligible: false, reason: "This workspace's businesses use different currencies, so an all-business approval ceiling cannot be compared with this exposure; the owner must decide." };
  }
  const byId = new Map(members.map((m) => [m.userId, m]));
  const seen = new Set<string>();
  let cur = byId.get(input.requesterId)?.managerId ?? null;
  while (cur && !seen.has(cur)) {
    if (cur === input.actorId) return { eligible: true, basis: "granted_supervisor" };
    seen.add(cur);
    cur = byId.get(cur)?.managerId ?? null;
  }
  return { eligible: false, reason: "Only the requester's supervisors may decide this request." };
}

/** Owner-only: issue or revoke (null) a bounded approval grant. Preserves the member's other authority limits. */
export async function setApprovalGrant(workspaceId: string, actorId: string, userId: string, grant: { domains: string[]; businessId?: string | null; expiresAt: Date; maxAmountCents?: number } | null, sessionId?: string) {
  { const { assertPrivilegedAssurance } = await import("@/services/auth/privileged-mfa-policy"); await assertPrivilegedAssurance({ workspaceId, userId: actorId, sessionId: sessionId ?? null }); }
  return db.$transaction(async (tx: Prisma.TransactionClient) => {
    const owner = await tx.workspaceMembership.findFirst({ where: { workspaceId, userId: actorId, role: "owner", isActive: true, suspendedAt: null, offboardedAt: null }, select: { id: true } });
    if (!owner) throw new BadRequestError("Only the workspace owner can grant approval authority.");
    if (userId === actorId) throw new BadRequestError("You cannot change your own approval authority.");
    const m = await tx.workspaceMembership.findFirst({ where: { workspaceId, userId, isActive: true, suspendedAt: null, offboardedAt: null }, select: { id: true, role: true, authorityLimits: true } });
    if (!m || m.role === "owner") throw new BadRequestError("That person is not an eligible active member.");
    let stored: ApprovalGrant | null = null;
    if (grant) {
      const domains = [...new Set(grant.domains.map((d) => d.toUpperCase()))];
      if (domains.length === 0 || domains.some((d) => !DELEGABLE_APPROVAL_DOMAINS.has(d))) throw new BadRequestError("Only routine operational domains can be delegated.");
      if (!Number.isFinite(grant.expiresAt.getTime()) || grant.expiresAt.getTime() <= Date.now() || grant.expiresAt.getTime() > Date.now() + 366 * 86_400_000) throw new BadRequestError("An approval grant needs a future expiry within one year.");
      if (grant.businessId) {
        const b = await tx.ownerBusiness.findFirst({ where: { id: grant.businessId, workspaceId }, select: { id: true } });
        if (!b) throw new BadRequestError("That business is not in this workspace.");
      }
      const maxAmountCents = grant.maxAmountCents ?? 0;
      if (!Number.isSafeInteger(maxAmountCents) || maxAmountCents < 0 || maxAmountCents > 100_000_000_00) throw new BadRequestError("The approval amount ceiling is out of range.");
      stored = { domains, businessId: grant.businessId ?? null, expiresAt: grant.expiresAt.toISOString(), maxAmountCents };
    }
    const prev = (m.authorityLimits as Record<string, unknown> | null) ?? {};
    const { approvalGrant: _old, ...rest } = prev; void _old;
    const next = stored ? { ...rest, approvalGrant: stored } : rest;
    await tx.workspaceMembership.update({ where: { id: m.id }, data: { authorityLimits: Object.keys(next).length ? (next as Prisma.InputJsonValue) : Prisma.DbNull } });
    await emitAuditEvent({ eventName: AUDIT_EVENTS.WORKSPACE_MEMBER_AUTHORITY_CHANGED, workspaceId, actorId, entityType: "workspace_membership", entityId: m.id, payload: { userId, approvalGrant: stored }, visibility: "internal" }, tx as never);
    return stored;
  });
}
