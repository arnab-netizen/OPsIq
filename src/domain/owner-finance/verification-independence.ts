/**
 * Owner Finance — presentation classification of a verification's independence.
 *
 * Single source for the wording and the "counts as independent" rule. NULL/unknown (legacy rows, or
 * verification recorded before the action was completed) is never independent. Pure (no I/O).
 */
export type VerificationIndependenceKind = "INDEPENDENT" | "SELF_ATTESTED" | "UNKNOWN";

export interface VerificationIndependenceView {
  kind: VerificationIndependenceKind;
  label: string;
  independent: boolean;
}

export function classifyVerificationIndependence(independence: string | null | undefined): VerificationIndependenceView {
  if (independence === "INDEPENDENT") return { kind: "INDEPENDENT", label: "Independently verified", independent: true };
  if (independence === "SELF_ATTESTED") return { kind: "SELF_ATTESTED", label: "Self-attested (no other eligible verifier)", independent: false };
  return { kind: "UNKNOWN", label: "Independence not recorded", independent: false };
}
