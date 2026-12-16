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
 * Not modelled (requests carry no amount or risk score): amount ceilings and risk tiers; those domains stay owner-reserved.
 */
import { db } from "@/lib/db";
import { BadRequestError } from "@/infra/errors";
import { AUDIT_EVENTS } from "@/domain/constants/audit-events";
import { emitAuditEvent } from "@/infra/audit";
import { Prisma } from "@/generated/prisma/client";

/** Domains an owner-issued grant may cover. Everything else is owner-reserved. */
export const DELEGABLE_APPROVAL_DOMAINS: ReadonlySet<string> = new Set(["OPERATIONS", "STAFF_SCHEDULING", "PROCESS", "INVENTORY_ROUTINE", "CUSTOMER_SERVICE"]);

export interface ApprovalGrant { domains: string[]; businessId: string | null; expiresAt: string; maxAmountCents: number }
export type ApproverVerdict = { eligible: true; basis: "owner" | "granted_supervisor" } | { eligible: false; reason: string };
type Client = Pick<Prisma.TransactionClient, "workspaceMembership"> & Partial<Pick<Prisma.TransactionClient, "$queryRaw">>;

export function readApprovalGrant(limits: unknown): ApprovalGrant | null {
  const g = (limits as { approvalGrant?: unknown } | null)?.approvalGrant as Partial<ApprovalGrant> | undefined;
  if (!g || !Array.isArray(g.domains) || typeof g.expiresAt !== "string") return null;
  return { domains: g.domains.map(String), businessId: typeof g.businessId === "string" ? g.businessId : null, expiresAt: g.expiresAt, maxAmountCents: Number.isSafeInteger(g.maxAmountCents) && (g.maxAmountCents as number) > 0 ? (g.maxAmountCents as number) : 0 };
}

export async function resolveApproverEligibility(
  input: { workspaceId: string; actorId: string; requesterId: string; actionDomain: string | null; businessId: string | null; amountCents?: bigint | number | null; now?: Date; /** Inside a transaction: share-lock the workspace memberships first so a concurrent revoke/suspension/reporting-line change cannot commit between this check and the caller's commit. */ lockMemberships?: boolean },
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
  // Financial exposure: the amount on an approval request is caller-declared and no authoritative per-action exposure record exists
  // (OwnerActionAssignment carries no amount; execution consumers enforce their own caps). A declared figure therefore never proves
  // that no money is at stake, and a ceiling is never honoured for a delegated approver: any request that declares exposure, or none,
  // is owner-reserved. Delegation covers only routine requests in delegable domains (the bound assignment is re-checked at decision
  // time). Closure: an authoritative exposure source on the canonical execution backbone (see restrictions register, section 7).
  if (input.amountCents == null) return { eligible: false, reason: "The financial exposure was not declared; the owner must decide." };
  if (Number(input.amountCents) !== 0) return { eligible: false, reason: "Requests that declare financial exposure are decided by the owner." };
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
