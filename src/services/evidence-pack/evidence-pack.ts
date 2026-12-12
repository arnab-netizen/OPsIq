/**
 * Independently verifiable evidence pack for one governed decision-to-outcome chain (pure: no I/O, no clock, no DB).
 *
 * What it adds over the chain read model (`owner-outcome-chain.service.ts`): a scoped, redacted, final-content pack with a coverage
 * manifest, record-lineage checks, and a purpose-separated signature that a third party can verify offline with
 * `scripts/verify-evidence-pack.mjs` (Node only, no OpsIQ code, no network). The verifier script is deliberately a separate,
 * dependency-free copy of the canonicalisation and verification rules below; `evidence-pack.test.ts` pins that both agree.
 *
 * Claims are limited to integrity and key origin. A signature proves the pack bytes are unchanged since export and were signed by the
 * key with the stated fingerprint. It never proves the recorded business facts are true, that proof artefacts were inspected, or any
 * compliance or assurance status. An embedded public key never establishes issuer authenticity: provenance is VERIFIED only when the
 * fingerprint is in a trusted set the verifier obtained independently.
 *
 * Signature compatibility: this scheme is new and additive. It does not alter `signDecisionAsymmetric` or any existing hash, so every
 * historical decision hash and signature keeps verifying exactly as before.
 */
import { createHash, createPublicKey, verify as cryptoVerify } from "node:crypto";

export const EVIDENCE_PACK_SCHEMA = "opsiq.evidence-pack/1" as const;
export const EVIDENCE_PACK_FORMAT_VERSION = 1;
export const EVIDENCE_PACK_PURPOSE = "outcome-chain-evidence-v1" as const;
export const SIGN_DOMAIN_PREFIX = "opsiq.sign.v1\n" as const;
export const SIGNATURE_ALG = "ECDSA-SHA256" as const;
const HEX64 = /^[0-9a-f]{64}$/;
const HEX_ONLY = /^[0-9a-f]+$/;

/** Fields never exported: internal idempotency/dedup material, not evidence. Disclosed in the manifest. */
export const OMITTED_INTERNAL_FIELDS = ["requestFingerprint", "idempotencyKey", "assessmentFingerprint"] as const;
/** Actor identifier fields replaced by per-export pseudonyms (actor-1, actor-2, ... by first appearance). */
export const PSEUDONYMISED_ACTOR_FIELDS = ["decidedById", "assessedById"] as const;

// Disclosure vocabulary guard: the pack makes integrity claims only. These terms assert assurance/compliance status OpsIQ cannot prove.
const UNSUPPORTED_CLAIM_TERMS = [
  "certified", "compliant", "compliance achieved", "guarantee", "guaranteed", "audited", "soc 2", "soc2", "iso 27001", "iso27001",
  "tamper-proof", "tamperproof", "legally binding", "court-admissible", "independently audited",
] as const;

export const PACK_CLAIMS = {
  proves: [
    "The exported content is byte-for-byte unchanged since it was signed (content digest and manifest are covered by the signature).",
    "The signature was made by the private key matching the stated public key fingerprint, for this purpose and this scope only.",
    "The exported records form a contiguous, linearly linked history for this chain (decisions and assessment versions).",
  ],
  doesNotProve: [
    "That the recorded business facts, measurements, owner statements or outcomes are true.",
    "That proof artefacts or underlying source systems were inspected by the signer.",
    "Who the key holder is: key provenance is verified only against a trusted fingerprint the verifier obtained independently.",
    "Any regulatory, compliance, certification or independent-assurance status.",
  ],
} as const;

export const PACK_NOT_INCLUDED = [
  "Execution task detail rows and proof attachments (referenced by id and summarised by assessment status fields only).",
  "The audit event trail for these records.",
  "Other chains, other businesses and other workspaces.",
] as const;

export function assertNoUnsupportedClaims(...texts: readonly string[]): void {
  for (const t of texts) {
    const lower = t.toLowerCase();
    for (const term of UNSUPPORTED_CLAIM_TERMS) {
      if (lower.includes(term)) throw new Error(`EVIDENCE_PACK_UNSUPPORTED_CLAIM:${term}`);
    }
  }
}

// ---- canonical JSON (independent of every other OpsIQ serialiser; pinned by tests against the offline verifier) ----------------------
function norm(v: unknown, seen: Set<object>): unknown {
  if (v === null || typeof v === "string" || typeof v === "boolean") return v;
  if (typeof v === "number") {
    if (!Number.isFinite(v)) throw new Error("CANONICAL_NON_FINITE");
    return v;
  }
  if (typeof v === "undefined") return null;
  if (typeof v !== "object") throw new Error("CANONICAL_UNSUPPORTED_TYPE");
  if (seen.has(v)) throw new Error("CANONICAL_CYCLE");
  seen.add(v);
  try {
    if (Array.isArray(v)) return v.map((x) => norm(x, seen));
    // Null-prototype: a key named "__proto__" must be an ordinary own property, never a prototype assignment that drops the field.
    const out: Record<string, unknown> = Object.create(null) as Record<string, unknown>;
    for (const k of Object.keys(v as object).sort()) {
      const x = (v as Record<string, unknown>)[k];
      if (x !== undefined) out[k] = norm(x, seen);
    }
    return out;
  } finally {
    seen.delete(v);
  }
}
export const canonicalJson = (v: unknown): string => JSON.stringify(norm(v, new Set()));
export const sha256Hex = (s: string): string => createHash("sha256").update(s, "utf8").digest("hex");

export const keyIdOfPublicKeyPem = (pem: string): string => sha256Hex(pem).slice(0, 16);
export const fingerprintOfPublicKeyPem = (pem: string): string => sha256Hex(pem);

export const scopeDigestOf = (s: { workspaceId: string; businessId: string; chainKey: string }): string =>
  sha256Hex(canonicalJson({ kind: "opsiq.evidence-pack-scope/1", purpose: EVIDENCE_PACK_PURPOSE, formatVersion: EVIDENCE_PACK_FORMAT_VERSION, ...s }));

/** generatedAt is bound twice: inside the content digest (so an unsigned pack's consistency check detects a change) and in the signed message. */
export const contentDigestOf = (content: unknown, manifest: unknown, generatedAt: string): string => sha256Hex(canonicalJson({ content, manifest, generatedAt }));
const ISO_UTC = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,9})?Z$/;
const isIsoUtc = (s: unknown): s is string => typeof s === "string" && ISO_UTC.test(s) && !Number.isNaN(Date.parse(s));

export function signedMessage(i: { scopeDigest: string; contentDigest: string; keyId: string; generatedAt: string }): Buffer {
  return Buffer.from(
    SIGN_DOMAIN_PREFIX + canonicalJson({ purpose: EVIDENCE_PACK_PURPOSE, formatVersion: EVIDENCE_PACK_FORMAT_VERSION, scopeDigest: i.scopeDigest, contentDigest: i.contentDigest, keyId: i.keyId, generatedAt: i.generatedAt }),
    "utf8"
  );
}

// ---- redaction ---------------------------------------------------------------------------------------------------------------------
type Json = null | boolean | number | string | Json[] | { [k: string]: Json };
type Obj = { [k: string]: Json };

/**
 * Final-content preparation: JSON round-trip (Dates become ISO strings), internal fields dropped, actor identifiers pseudonymised
 * consistently across the whole chain. Free text is NOT altered (it is the owner's own record, exported to the authorised owner);
 * that is disclosed in the manifest rather than hidden.
 */
export function prepareChainForExport(chain: unknown): { chain: Obj; actorCount: number } {
  const plain = JSON.parse(JSON.stringify(chain)) as Obj;
  const actors = new Map<string, string>();
  const pseudo = (id: string): string => {
    let p = actors.get(id);
    if (!p) { p = `actor-${actors.size + 1}`; actors.set(id, p); }
    return p;
  };
  const walk = (v: Json): Json => {
    if (Array.isArray(v)) return v.map(walk);
    if (v && typeof v === "object") {
      const o: Obj = Object.create(null) as Obj;
      for (const k of Object.keys(v)) {
        if ((OMITTED_INTERNAL_FIELDS as readonly string[]).includes(k)) continue;
        const x = (v as Obj)[k];
        if ((PSEUDONYMISED_ACTOR_FIELDS as readonly string[]).includes(k) && typeof x === "string") o[k] = pseudo(x);
        else o[k] = walk(x);
      }
      return o;
    }
    return v;
  };
  // Walk decisions first, then assessments, so pseudonym numbering is stable and independent of object key order.
  const decisions = walk((plain.decisions ?? []) as Json);
  const assessments = walk((plain.assessments ?? []) as Json);
  const rest = walk({ ...plain, decisions: [], assessments: [] } as Json) as Obj;
  const decs = decisions as Json[];
  const asss = assessments as Json[];
  return {
    chain: { ...rest, decisions: decs, assessments: asss, currentDecision: decs.length ? decs[decs.length - 1] : null, currentAssessment: asss.length ? asss[asss.length - 1] : null },
    actorCount: actors.size,
  };
}

// ---- pack ---------------------------------------------------------------------------------------------------------------------------
export interface PackSigner {
  /** PEM (SPKI) of the signing key's public half; identity is its SHA-256. */
  readonly publicKeyPem: string;
  /** Signs the exact message bytes, returns hex. */
  readonly sign: (message: Buffer) => string;
}

export interface EvidencePack {
  schema: typeof EVIDENCE_PACK_SCHEMA;
  formatVersion: number;
  purpose: typeof EVIDENCE_PACK_PURPOSE;
  generatedAt: string;
  scope: { workspaceId: string; businessId: string; chainKey: string; scopeDigest: string };
  content: { chain: Obj };
  manifest: Obj;
  contentDigest: string;
  signature:
    | { status: "SIGNED"; alg: typeof SIGNATURE_ALG; keyId: string; fingerprint: string; publicKey: string; value: string }
    | { status: "UNSIGNED"; reason: string };
}

const rangeOf = (nums: number[]): [number, number] | null => (nums.length ? [Math.min(...nums), Math.max(...nums)] : null);

export function buildEvidencePack(a: {
  workspaceId: string; businessId: string; chainKey: string; chain: unknown; generatedAt: string; signer: PackSigner | null; unsignedReason: string;
}): EvidencePack {
  const { chain, actorCount } = prepareChainForExport(a.chain);
  const decisions = (chain.decisions as Obj[]) ?? [];
  const assessments = (chain.assessments as Obj[]) ?? [];
  const redaction = {
    actorIdentifiers: `Replaced by per-export pseudonyms (${actorCount} distinct); the mapping is not exported and pseudonyms are not stable across exports.`,
    omittedFields: [...OMITTED_INTERNAL_FIELDS],
    freeText: "Not modified: owner reasons, commitment text and input snapshots are exported as recorded.",
  };
  const completeness =
    "Complete for the identified chain at generatedAt: every decision record and every assessment version stored for this chain key in this workspace and business. Not a statement about anything outside these records.";
  const manifest: Obj = {
    sources: ["owner_decision_records", "owner_outcome_assessments"],
    counts: { decisions: decisions.length, assessments: assessments.length },
    sections: { decisionsDigest: sha256Hex(canonicalJson(decisions)), assessmentsDigest: sha256Hex(canonicalJson(assessments)) },
    lineage: {
      decisionSequences: rangeOf(decisions.map((d) => Number(d.sequence))),
      assessmentVersions: rangeOf(assessments.map((d) => Number(d.version))),
    },
    completeness,
    notIncluded: [...PACK_NOT_INCLUDED],
    redaction,
    claims: { proves: [...PACK_CLAIMS.proves], doesNotProve: [...PACK_CLAIMS.doesNotProve] },
  };
  assertNoUnsupportedClaims(completeness, redaction.freeText, redaction.actorIdentifiers, ...PACK_CLAIMS.proves, ...PACK_NOT_INCLUDED);

  const content = { chain };
  if (!isIsoUtc(a.generatedAt)) throw new Error("EVIDENCE_PACK_GENERATED_AT_INVALID");
  const contentDigest = contentDigestOf(content, manifest, a.generatedAt);
  const scopeDigest = scopeDigestOf({ workspaceId: a.workspaceId, businessId: a.businessId, chainKey: a.chainKey });
  let signature: EvidencePack["signature"];
  if (a.signer) {
    const fingerprint = fingerprintOfPublicKeyPem(a.signer.publicKeyPem);
    const keyId = keyIdOfPublicKeyPem(a.signer.publicKeyPem);
    signature = {
      status: "SIGNED", alg: SIGNATURE_ALG, keyId, fingerprint, publicKey: a.signer.publicKeyPem,
      value: a.signer.sign(signedMessage({ scopeDigest, contentDigest, keyId, generatedAt: a.generatedAt })),
    };
  } else {
    signature = { status: "UNSIGNED", reason: a.unsignedReason };
  }
  return {
    schema: EVIDENCE_PACK_SCHEMA, formatVersion: EVIDENCE_PACK_FORMAT_VERSION, purpose: EVIDENCE_PACK_PURPOSE, generatedAt: a.generatedAt,
    scope: { workspaceId: a.workspaceId, businessId: a.businessId, chainKey: a.chainKey, scopeDigest },
    content, manifest, contentDigest, signature,
  };
}

// ---- verification (mirrored, dependency-free, in scripts/verify-evidence-pack.mjs) ------------------------------------------------
/** Unsigned packs fail by default so stripping a signature can never look like success; `allowUnsigned` is an explicit opt-in for consistency-only checks. */
export interface VerifyOptions { trustedFingerprints?: readonly string[]; allowUnsigned?: boolean }
export interface VerifyResult {
  /** True only when internal consistency holds AND the signature is valid (or unsigned was explicitly allowed). Never implies issuer identity. */
  ok: boolean;
  /** Layer 1: digests, manifest, lineage and timestamp are self-consistent. Says nothing about who produced the pack. */
  internalConsistency: boolean;
  /** Layer 2: a signature is present and valid for this exact scope, content and generatedAt under the embedded key. */
  signatureValid: boolean;
  /** Layer 3: the signing key fingerprint is in the trusted set the verifier supplied independently. */
  issuerTrusted: boolean;
  failures: string[];
  authenticity: "VERIFIED" | "UNVERIFIED_KEY_PROVENANCE" | "NOT_SIGNED" | "FAILED";
  fingerprint: string | null;
}

const fingerprintTrusted = (fp: string, trusted: readonly string[]): boolean =>
  trusted.some((t) => {
    const n = String(t).replace(/\s+/g, "").toLowerCase();
    return HEX_ONLY.test(n) && n.length >= 32 && fp.startsWith(n);
  });

export function verifyEvidencePack(input: unknown, o: VerifyOptions = {}): VerifyResult {
  try {
    return verifyInner(input, o);
  } catch {
    return { ok: false, internalConsistency: false, signatureValid: false, issuerTrusted: false, failures: ["PACK_MALFORMED"], authenticity: "FAILED", fingerprint: null };
  }
}

function verifyInner(input: unknown, o: VerifyOptions): VerifyResult {
  const failures: string[] = [];
  let authenticity: VerifyResult["authenticity"] = "FAILED";
  let fingerprint: string | null = null;
  const p = input as Partial<EvidencePack> | null;
  if (!p || typeof p !== "object" || p.schema !== EVIDENCE_PACK_SCHEMA || p.formatVersion !== EVIDENCE_PACK_FORMAT_VERSION || p.purpose !== EVIDENCE_PACK_PURPOSE) {
    return { ok: false, internalConsistency: false, signatureValid: false, issuerTrusted: false, failures: ["PACK_SCHEMA_INVALID"], authenticity, fingerprint };
  }
  const scope = p.scope; const content = p.content; const manifest = p.manifest as Obj | undefined; const sig = p.signature;
  if (!scope || !content || !manifest || !sig || typeof p.contentDigest !== "string") return { ok: false, internalConsistency: false, signatureValid: false, issuerTrusted: false, failures: ["PACK_FIELDS_MISSING"], authenticity, fingerprint };

  try {
    if (scopeDigestOf({ workspaceId: scope.workspaceId, businessId: scope.businessId, chainKey: scope.chainKey }) !== scope.scopeDigest) failures.push("SCOPE_DIGEST_MISMATCH");
    if (!isIsoUtc(p.generatedAt)) failures.push("GENERATED_AT_INVALID");
    else if (contentDigestOf(content, manifest, p.generatedAt) !== p.contentDigest) failures.push("CONTENT_DIGEST_MISMATCH");
  } catch { failures.push("CANONICALISATION_FAILED"); }

  const chain = content.chain as Obj | undefined;
  const decisions = (chain?.decisions as Obj[] | undefined) ?? [];
  const assessments = (chain?.assessments as Obj[] | undefined) ?? [];
  if (!chain || !Array.isArray(chain.decisions) || !Array.isArray(chain.assessments)) failures.push("CHAIN_SHAPE_INVALID");
  else {
    const counts = manifest.counts as Obj | undefined;
    if (!counts || counts.decisions !== decisions.length || counts.assessments !== assessments.length) failures.push("MANIFEST_COUNT_MISMATCH");
    const sections = manifest.sections as Obj | undefined;
    try {
      if (!sections || sections.decisionsDigest !== sha256Hex(canonicalJson(decisions)) || sections.assessmentsDigest !== sha256Hex(canonicalJson(assessments))) failures.push("SECTION_DIGEST_MISMATCH");
      if (canonicalJson(chain.currentDecision ?? null) !== canonicalJson(decisions.length ? decisions[decisions.length - 1] : null)) failures.push("DERIVED_VIEW_MISMATCH");
      if (canonicalJson(chain.currentAssessment ?? null) !== canonicalJson(assessments.length ? assessments[assessments.length - 1] : null)) failures.push("DERIVED_VIEW_MISMATCH");
    } catch { failures.push("CANONICALISATION_FAILED"); }
    decisions.forEach((d, i) => {
      if (d.sequence !== i + 1) failures.push(`LINEAGE_DECISION_SEQUENCE:${i}`);
      if ((d.supersedesId ?? null) !== (i === 0 ? null : decisions[i - 1].id)) failures.push(`LINEAGE_DECISION_LINK:${i}`);
      if (d.candidateId !== scope.chainKey) failures.push(`LINEAGE_DECISION_CHAIN:${i}`);
    });
    const decisionIds = new Set(decisions.map((d) => d.id));
    assessments.forEach((a, i) => {
      if (a.version !== i + 1) failures.push(`LINEAGE_ASSESSMENT_VERSION:${i}`);
      if ((a.previousAssessmentId ?? null) !== (i === 0 ? null : assessments[i - 1].id)) failures.push(`LINEAGE_ASSESSMENT_LINK:${i}`);
      if (a.chainKey !== scope.chainKey) failures.push(`LINEAGE_ASSESSMENT_CHAIN:${i}`);
      if (a.ownerDecisionId != null && !decisionIds.has(a.ownerDecisionId)) failures.push(`LINEAGE_DANGLING_DECISION_LINK:${i}`);
    });
  }

  const consistencyFailures = failures.length;
  let signatureValid = false;
  let issuerTrusted = false;
  if (sig.status === "UNSIGNED") {
    authenticity = "NOT_SIGNED";
    if (!o.allowUnsigned) failures.push("UNSIGNED_PACK");
  } else if (sig.status === "SIGNED" && sig.alg === SIGNATURE_ALG && typeof sig.publicKey === "string" && typeof sig.value === "string" && HEX64.test(String(sig.fingerprint))) {
    let sigOk = false;
    if (fingerprintOfPublicKeyPem(sig.publicKey) !== sig.fingerprint) failures.push("KEY_FINGERPRINT_MISMATCH");
    else if (keyIdOfPublicKeyPem(sig.publicKey) !== sig.keyId) failures.push("KEY_ID_MISMATCH");
    else {
      try {
        sigOk = cryptoVerify("sha256", signedMessage({ scopeDigest: scope.scopeDigest, contentDigest: p.contentDigest, keyId: sig.keyId, generatedAt: String(p.generatedAt) }), createPublicKey(sig.publicKey), Buffer.from(sig.value, "hex"));
      } catch { sigOk = false; }
      if (!sigOk) failures.push("SIGNATURE_INVALID");
    }
    if (sigOk) {
      signatureValid = true;
      fingerprint = sig.fingerprint;
      const trusted = o.trustedFingerprints;
      if (trusted && trusted.length > 0) {
        if (fingerprintTrusted(sig.fingerprint, trusted)) { authenticity = "VERIFIED"; issuerTrusted = true; }
        else { authenticity = "FAILED"; failures.push("KEY_NOT_TRUSTED"); }
      } else authenticity = "UNVERIFIED_KEY_PROVENANCE";
    }
  } else failures.push("SIGNATURE_BLOCK_INVALID");

  return { ok: failures.length === 0, internalConsistency: consistencyFailures === 0, signatureValid, issuerTrusted, failures, authenticity: failures.length === 0 ? authenticity : authenticity === "NOT_SIGNED" ? "NOT_SIGNED" : "FAILED", fingerprint };
}
