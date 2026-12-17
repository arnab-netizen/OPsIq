/**
 * Privileged-access MFA policy. Design intent:
 *  - Risk, not headcount: a member is "elevated" when they are an owner/admin AND hold real authority over others or money
 *    (other active members, an approval grant, a money cap, or an enabled enterprise SSO config). A solo owner with none of
 *    that is only advised; it never blocks solopreneur use.
 *  - Enrollment is not assurance: holding a factor is not enough. ACTUAL session assurance is Session.mfaVerifiedAt (set only
 *    when the session was issued after a verified second factor). An enrolled-but-unassured session (e.g. an SSO or older
 *    session) must step up before privileged actions.
 *  - Enterprise (SSO enabled): a passkey must be enrolled in addition to an assured session. Session.mfaMethod records WHICH
 *    factor class assured the session, so the CURRENT session must itself be passkey-assured (a TOTP session is refused).
 *  - Recovery: recovery codes are break-glass only. Factor reset is owner-only (disableMfa/reset audited; an admin can never
 *    reset the owner). Enforcement is OFF unless PRIVILEGED_MFA_ENFORCE=1 (owner-controlled production setting).
 */
import { db } from "@/lib/db";
import { ForbiddenError } from "@/infra/errors";
import { readApprovalGrant } from "@/services/owner-mode/approval-routing.service";
import { mfaMethods } from "@/services/auth/mfa.service";

export type PrivilegedMfaVerdict = "ok" | "advise" | "enrollment_required" | "step_up_required" | "phishing_resistant_required";

export interface PrivilegedMfaInput {
  role: string;
  elevated: boolean;
  factors: { totp: boolean; passkey: boolean };
  sessionAssured: boolean;
  /** The CURRENT session was assured by a passkey (phishing-resistant), not merely by a TOTP/recovery code. */
  sessionPhishingResistant: boolean;
  enterprisePhishingResistant: boolean;
  enforce: boolean;
}

export function privilegedMfaVerdict(i: PrivilegedMfaInput): PrivilegedMfaVerdict {
  // Assurance follows ACTUAL authority (`elevated`), not the role name: a delegated manager who exercises an approval grant or a money cap is held to it too.
  if (!i.elevated) return "ok";
  const hasAny = i.factors.totp || i.factors.passkey;
  const block = (v: PrivilegedMfaVerdict): PrivilegedMfaVerdict => (i.enforce ? v : "advise");
  if (!hasAny) return block("enrollment_required");
  if (i.enterprisePhishingResistant && !i.factors.passkey) return block("phishing_resistant_required");
  if (!i.sessionAssured) return block("step_up_required");
  if (i.enterprisePhishingResistant && !i.sessionPhishingResistant) return block("phishing_resistant_required");
  return "ok";
}

/** Gather the real inputs (membership, authority, SSO, enrolled factors, the CURRENT session's assurance). */
export async function evaluatePrivilegedAccess(input: { workspaceId: string; userId: string; sessionId?: string | null }): Promise<PrivilegedMfaVerdict> {
  const [m, others, sso, session, factors] = await Promise.all([
    db.workspaceMembership.findFirst({ where: { workspaceId: input.workspaceId, userId: input.userId, isActive: true, suspendedAt: null, offboardedAt: null }, select: { role: true, authorityLimits: true } }),
    db.workspaceMembership.count({ where: { workspaceId: input.workspaceId, userId: { not: input.userId }, isActive: true, suspendedAt: null, offboardedAt: null } }),
    db.workspaceSsoConfig.findFirst({ where: { workspaceId: input.workspaceId, enabled: true }, select: { id: true } }),
    input.sessionId ? db.session.findFirst({ where: { id: input.sessionId, userId: input.userId, revokedAt: null, expiresAt: { gt: new Date() } }, select: { mfaVerifiedAt: true, mfaMethod: true } }) : Promise.resolve(null),
    mfaMethods(input.userId),
  ]);
  if (!m) throw new ForbiddenError("Not an active member of this workspace.");
  const limits = m.authorityLimits as { maxAmountCents?: unknown } | null;
  const holdsMoneyOrApprovalAuthority = !!readApprovalGrant(m.authorityLimits) || (typeof limits?.maxAmountCents === "number" && limits.maxAmountCents > 0);
  const elevated = holdsMoneyOrApprovalAuthority || ((m.role === "owner" || m.role === "admin") && (others > 0 || !!sso));
  return privilegedMfaVerdict({ role: m.role, elevated, factors, sessionAssured: !!session?.mfaVerifiedAt, sessionPhishingResistant: session?.mfaMethod === "passkey", enterprisePhishingResistant: !!sso, enforce: process.env.PRIVILEGED_MFA_ENFORCE === "1" });
}

/** Step-up gate for privileged mutations. A missing, omitted or revoked session is never assured (omitting the session id cannot skip the gate). No-op while enforcement is off. */
export async function assertPrivilegedAssurance(input: { workspaceId: string; userId: string; sessionId?: string | null }): Promise<void> {
  if (process.env.PRIVILEGED_MFA_ENFORCE !== "1") return;
  const v = await evaluatePrivilegedAccess(input);
  if (v !== "ok" && v !== "advise") throw new ForbiddenError(`Additional verification is required for this action (${v}). Sign in again with your second factor${v === "phishing_resistant_required" ? " using a passkey" : ""}.`);
}
