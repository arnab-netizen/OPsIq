/**
 * Business-facts assessment for non-Finance domains, built from the persisted, owner-confirmed OwnerDataIntake records
 * (the existing fact store). Reuses the domain intake adapter, contradiction resolver, data-quality score and diagnosis
 * permission unchanged. Finance is excluded: it has its own state-level conflict gate (owner-guidance/cash-finance-conflict).
 * Nothing is invented: only owner-confirmed intakes with a target domain contribute; unknown stays unknown.
 */
import { db } from "@/lib/db";
import { assembleBusinessFactsContract } from "@/domain/business-facts/intake-adapter";
import { detectAndResolveContradictions, hasBlockingContradiction } from "@/domain/business-facts/contradiction-resolver";
import { scoreDataQuality } from "@/domain/business-facts/data-quality";
import { assessDiagnosisPermission } from "@/domain/business-facts/diagnosis-permission";
import { FACT_CATEGORIES, type BusinessFactsContract } from "@/domain/business-facts/contract";
import { INTAKE_FIELD_SPECS, type IntakeTargetDomain } from "@/domain/owner-intake/field-specs";
import type { IntakeResult } from "@/domain/owner-intake/types";
import { NotFoundError } from "@/infra/errors";

export interface BusinessFactsAssessment {
  intakesUsed: number;
  intakesRejected: Array<{ intakeId: string; reason: string }>;
  permission: string;
  confidenceCap: number;
  blocksFinalRecommendation: boolean;
  blocksHighConfidence: boolean;
  reasons: string[];
  contradictions: Array<{ description: string; status: string }>;
  hasBlockingContradiction: boolean;
}

export async function assessBusinessFacts(workspaceId: string, businessId: string, now = new Date()): Promise<BusinessFactsAssessment> {
  const business = await db.ownerBusiness.findFirst({ where: { id: businessId, workspaceId }, select: { id: true, name: true, businessType: true, currency: true } });
  if (!business) throw new NotFoundError("OwnerBusiness", businessId);
  const intakes = await db.ownerDataIntake.findMany({
    where: { workspaceId, businessId, ownerConfirmed: true, targetDomain: { not: null, notIn: ["finance"] } },
    orderBy: { createdAt: "asc" },
  });
  const rejected: BusinessFactsAssessment["intakesRejected"] = [];
  let merged: BusinessFactsContract | null = null;
  let used = 0;
  for (const row of intakes) {
    const domain = row.targetDomain as IntakeTargetDomain;
    const res = assembleBusinessFactsContract({
      now,
      businessProfile: { workspace_id: workspaceId, business_id: businessId, name: business.name, industry: business.businessType, stage: "unspecified", base_currency: business.currency },
      conversion: {
        intake: { source: row.source, generatedAt: row.createdAt, rowCount: row.rowCount, mappedFields: row.mappedFields, unmappedColumns: row.unmappedColumns, records: row.records, validationStatus: row.validationStatus, normalizationStatus: row.normalizationStatus, errorReport: row.errorReport, ownerConfirmed: false } as unknown as IntakeResult,
        targetDomain: domain, fieldSpecs: INTAKE_FIELD_SPECS[domain], sourceDocumentId: row.id,
      },
    });
    if (!res.ok) { rejected.push({ intakeId: row.id, reason: res.errors.map((e) => `${e.path}: ${e.message}`).join("; ").slice(0, 300) }); continue; }
    used += 1;
    if (!merged) { merged = res.contract; continue; }
    const m = merged as unknown as Record<string, unknown[]>; const c = res.contract as unknown as Record<string, unknown[]>;
    for (const k of FACT_CATEGORIES) m[k] = [...m[k], ...c[k]];
    m.source_documents = [...m.source_documents, ...c.source_documents];
    m.missing_data = [...m.missing_data, ...c.missing_data];
  }
  if (!merged) {
    return { intakesUsed: 0, intakesRejected: rejected, permission: "INSUFFICIENT_DATA", confidenceCap: 0, blocksFinalRecommendation: true, blocksHighConfidence: true, reasons: ["No owner-confirmed non-Finance intake exists for this business."], contradictions: [], hasBlockingContradiction: false };
  }
  const resolved = detectAndResolveContradictions({ ...merged, contradictions: [] });
  const blocking = hasBlockingContradiction(resolved);
  const score = scoreDataQuality(resolved, { now });
  const perm = assessDiagnosisPermission(score, {
    blockingMissingCount: resolved.missing_data.filter((d) => d.blocking).length,
    hasContradictoryEvidence: blocking,
  });
  return {
    intakesUsed: used, intakesRejected: rejected, permission: perm.permission, confidenceCap: perm.confidenceCap,
    blocksFinalRecommendation: perm.blocksFinalRecommendation, blocksHighConfidence: perm.blocksHighConfidence, reasons: perm.reasons,
    contradictions: resolved.contradictions.map((c) => ({ description: c.description, status: c.status })), hasBlockingContradiction: blocking,
  };
}
