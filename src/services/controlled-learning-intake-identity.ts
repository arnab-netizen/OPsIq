/**
 * Candidates created through the public API carry their own identity namespace, scoped to the business: an API submission can never
 * occupy the (workspace, fingerprint) identity of a server-bridge candidate (finance, process execution) nor collide with another
 * business's submission. The database uniqueness on (workspace, fingerprint) is unchanged.
 */
export const API_INTAKE_FINGERPRINT_PREFIX = "api-intake::";
export function apiIntakeFingerprint(workspaceId: string, businessId: string, ownerDecisionId: string, actionId: string, outcomeId: string): string {
  return API_INTAKE_FINGERPRINT_PREFIX + [workspaceId, businessId, ownerDecisionId, actionId, outcomeId].join("::");
}
export function isApiIntakeFingerprint(fingerprint: string | null | undefined): boolean {
  return typeof fingerprint === "string" && fingerprint.startsWith(API_INTAKE_FINGERPRINT_PREFIX);
}
