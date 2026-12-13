/**
 * Privileged-access MFA policy (pure; no I/O). Design intent:
 *  - Solopreneur usability: a workspace whose only active member is its owner is "advisory" — MFA is recommended, never forced.
 *  - Teams: owners/admins are privileged and must have a second factor ("enrollment_required"); enforcement is gated by
 *    PRIVILEGED_MFA_ENFORCE=1 so rollout is an owner-controlled production setting, otherwise the verdict is "advise".
 *  - Enterprise policy (workspace opted in, e.g. SSO workspaces): privileged users must hold a phishing-resistant factor (passkey);
 *    TOTP alone yields "phishing_resistant_required".
 *  - Recovery/emergency access: recovery codes remain the break-glass path and never satisfy the phishing-resistant requirement;
 *    only the owner can reset another privileged member's factors (audited), never an admin for the owner.
 * Secrets are never read here; MFA_SECRET_ENCRYPTION_KEY provisioning is an owner-only production step.
 */
export type PrivilegedMfaVerdict = "ok" | "advise" | "enrollment_required" | "phishing_resistant_required";

export interface PrivilegedMfaInput {
  role: string;
  activeMemberCount: number;
  factors: { totp: boolean; passkey: boolean };
  enterprisePhishingResistant: boolean;
  enforce: boolean;
}

export function privilegedMfaVerdict(i: PrivilegedMfaInput): PrivilegedMfaVerdict {
  const privileged = i.role === "owner" || i.role === "admin";
  if (!privileged) return "ok";
  const hasAny = i.factors.totp || i.factors.passkey;
  if (i.enterprisePhishingResistant) return i.factors.passkey ? "ok" : i.enforce ? "phishing_resistant_required" : "advise";
  if (hasAny) return "ok";
  if (i.activeMemberCount <= 1) return "advise";
  return i.enforce ? "enrollment_required" : "advise";
}
