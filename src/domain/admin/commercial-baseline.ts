/**
 * Commercial baseline: genuine external customers only.
 *
 * A registered account is a GENUINE EXTERNAL account only when an operator has recorded verified provenance for it
 * (classification EXTERNAL_CONFIRMED). Every other account -- internal, QA, acceptance, trial, or simply not yet
 * classified -- is EXCLUDED from commercial measurements (default-deny), so an unclassified or test account can never
 * inflate adoption. Classification is append-only (latest record wins); nothing is deleted and audit history is kept.
 */
import { z } from "zod/v4";

export const ACCOUNT_PROVENANCE_CLASSES = ["INTERNAL", "QA", "ACCEPTANCE", "TRIAL", "EXTERNAL_CONFIRMED"] as const;
export type AccountProvenanceClass = (typeof ACCOUNT_PROVENANCE_CLASSES)[number];

export const classifyAccountInputSchema = z.object({
  userId: z.string().uuid(),
  classification: z.enum(ACCOUNT_PROVENANCE_CLASSES),
  /** How the provenance was verified (e.g. "owner inspected directory", "known external business, contact confirmed"). */
  basis: z.string().trim().min(5).max(500),
});
export type ClassifyAccountInput = z.infer<typeof classifyAccountInputSchema>;

export interface BaselineAccountRow {
  userId: string;
  /** Latest recorded provenance; undefined = never classified (excluded). */
  classification?: AccountProvenanceClass;
  createdAt: Date;
  workspaceIds: string[];
  /** Distinct calendar days (UTC) on which the account had a session. */
  sessionDays: string[];
}

export interface CommercialBaselineInput {
  accounts: BaselineAccountRow[];
  /** Workspace ids with a completed first diagnosis (audit milestone). */
  diagnosedWorkspaceIds: Set<string>;
  /** Workspace ids with an active paid subscription. */
  payingWorkspaceIds: Set<string>;
  /** Beta requests with a qualification answer that do not match any registered account. */
  qualifiedProspectCount: number;
  now: Date;
}

export interface CommercialBaseline {
  registeredAccounts: number;
  byClassification: Record<AccountProvenanceClass | "UNCLASSIFIED", number>;
  genuineExternal: {
    registeredUsers: number;
    customerBusinesses: number;
    qualifiedProspects: number;
    activations: number;
    retained: number;
    paying: number;
  };
  excludedFromCommercialMetrics: number;
  definitions: Record<string, string>;
}

const RETAINED_MIN_GAP_DAYS = 7;

export const BASELINE_DEFINITIONS = {
  registeredUsers: "Accounts with operator-verified provenance EXTERNAL_CONFIRMED. Unclassified accounts are excluded.",
  customerBusinesses: "Distinct workspaces that a genuine external user belongs to.",
  qualifiedProspects: "Beta requests that gave a qualification answer and match no registered account (self-declared; not yet a user).",
  activations: "Genuine external customer businesses that completed a first diagnosis.",
  retained: `Genuine external users with a session at least ${RETAINED_MIN_GAP_DAYS} days after their first session day.`,
  paying: "Genuine external customer businesses with an active paid subscription (trial does not count).",
} as const;

export function buildCommercialBaseline(input: CommercialBaselineInput): CommercialBaseline {
  const by: CommercialBaseline["byClassification"] = { INTERNAL: 0, QA: 0, ACCEPTANCE: 0, TRIAL: 0, EXTERNAL_CONFIRMED: 0, UNCLASSIFIED: 0 };
  for (const a of input.accounts) by[a.classification ?? "UNCLASSIFIED"] += 1;
  const external = input.accounts.filter((a) => a.classification === "EXTERNAL_CONFIRMED");
  const businesses = new Set(external.flatMap((a) => a.workspaceIds));
  const retained = external.filter((a) => {
    const days = [...a.sessionDays].sort();
    if (days.length < 2) return false;
    const gap = (Date.parse(days[days.length - 1]) - Date.parse(days[0])) / 86_400_000;
    return gap >= RETAINED_MIN_GAP_DAYS;
  }).length;
  return {
    registeredAccounts: input.accounts.length,
    byClassification: by,
    genuineExternal: {
      registeredUsers: external.length,
      customerBusinesses: businesses.size,
      qualifiedProspects: input.qualifiedProspectCount,
      activations: [...businesses].filter((w) => input.diagnosedWorkspaceIds.has(w)).length,
      retained,
      paying: [...businesses].filter((w) => input.payingWorkspaceIds.has(w)).length,
    },
    excludedFromCommercialMetrics: input.accounts.length - external.length,
    definitions: { ...BASELINE_DEFINITIONS },
  };
}
