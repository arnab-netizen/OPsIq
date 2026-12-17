/**
 * Customer export of one governed decision-to-outcome chain as an independently verifiable evidence pack.
 * Reads through the existing workspace- and business-scoped `getOwnerOutcomeChain` (uniform 404 for foreign or unknown chains), so
 * tenant isolation is the existing guarantee, not a second implementation. Emits an audit event for every export.
 */
import { getOwnerOutcomeChain, type OutcomeChainRef } from "@/services/owner-outcome/owner-outcome-chain.service";
import { signMessageWithServiceKey } from "@/services/integrity/asymmetric";
import { emitAuditEvent } from "@/infra/audit";
import { AUDIT_EVENTS } from "@/domain/constants/audit-events";
import { buildEvidencePack, type EvidencePack, type PackSigner } from "./evidence-pack";

function serviceSigner(): { signer: PackSigner | null; reason: string } {
  try {
    const { publicKeyPem } = signMessageWithServiceKey(Buffer.from("opsiq.evidence-pack.probe", "utf8"));
    return {
      signer: { publicKeyPem, sign: (m: Buffer) => signMessageWithServiceKey(m).signatureHex },
      reason: "",
    };
  } catch {
    return { signer: null, reason: "SIGNING_KEY_NOT_CONFIGURED" };
  }
}

export async function exportOwnerOutcomeChainEvidencePack(
  workspaceId: string, actorId: string, businessId: string, ref: OutcomeChainRef
): Promise<EvidencePack> {
  const chain = await getOwnerOutcomeChain(workspaceId, businessId, ref);
  const { signer, reason } = serviceSigner();
  const pack = buildEvidencePack({
    workspaceId, businessId, chainKey: chain.chainKey, chain, generatedAt: new Date().toISOString(), signer, unsignedReason: reason,
  });
  await emitAuditEvent({
    eventName: AUDIT_EVENTS.OWNER_OUTCOME_EVIDENCE_PACK_EXPORTED, actorId, workspaceId,
    entityType: "owner_outcome_chain", entityId: chain.chainKey, visibility: "internal",
    payload: {
      businessId, chainKey: chain.chainKey, contentDigest: pack.contentDigest, scopeDigest: pack.scope.scopeDigest,
      signed: pack.signature.status === "SIGNED", decisions: chain.decisions.length, assessments: chain.assessments.length,
    },
  });
  return pack;
}
