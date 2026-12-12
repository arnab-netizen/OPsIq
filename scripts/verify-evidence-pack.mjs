#!/usr/bin/env node
/**
 * Offline verifier for an OpsIQ outcome-chain evidence pack. Node built-ins only: no OpsIQ code, no network, no database.
 *
 *   node scripts/verify-evidence-pack.mjs <pack.json> [--trust <key-fingerprint>]... [--allow-unsigned]
 *
 * Exit 0 only when every check passes; an UNSIGNED pack fails unless --allow-unsigned (consistency-only) is given.
 * Output is one JSON line: { ok, internalConsistency, signatureValid, issuerTrusted, authenticity, fingerprint, failures } -
 * three separate layers: self-consistency, signature validity, and issuer identity (only via --trust).
 * authenticity: VERIFIED (signature valid AND fingerprint is in the --trust set you obtained independently),
 *               UNVERIFIED_KEY_PROVENANCE (signature valid, but you gave no trusted fingerprint: the embedded key proves nothing about who signed),
 *               NOT_SIGNED, or FAILED.
 * A valid signature proves the content is unchanged and was signed by that key. It does not prove the recorded facts are true or any compliance status.
 * This file intentionally duplicates the rules in src/services/evidence-pack/evidence-pack.ts; a test pins that both agree.
 */
import { createHash, createPublicKey, verify as cryptoVerify } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const SCHEMA = "opsiq.evidence-pack/1", FORMAT = 1, PURPOSE = "outcome-chain-evidence-v1", PREFIX = "opsiq.sign.v1\n", ALG = "ECDSA-SHA256";
const HEX64 = /^[0-9a-f]{64}$/, HEX = /^[0-9a-f]+$/;
const sha256 = (s) => createHash("sha256").update(s, "utf8").digest("hex");

function norm(v, seen) {
  if (v === null || typeof v === "string" || typeof v === "boolean") return v;
  if (typeof v === "number") { if (!Number.isFinite(v)) throw new Error("NON_FINITE"); return v; }
  if (typeof v === "undefined") return null;
  if (typeof v !== "object") throw new Error("UNSUPPORTED");
  if (seen.has(v)) throw new Error("CYCLE");
  seen.add(v);
  try {
    if (Array.isArray(v)) return v.map((x) => norm(x, seen));
    const o = Object.create(null); // "__proto__" must stay an ordinary own property
    for (const k of Object.keys(v).sort()) { if (v[k] !== undefined) o[k] = norm(v[k], seen); }
    return o;
  } finally { seen.delete(v); }
}
const canon = (v) => JSON.stringify(norm(v, new Set()));
const scopeDigestOf = (s) => sha256(canon({ kind: "opsiq.evidence-pack-scope/1", purpose: PURPOSE, formatVersion: FORMAT, workspaceId: s.workspaceId, businessId: s.businessId, chainKey: s.chainKey }));
const message = (i) => Buffer.from(PREFIX + canon({ purpose: PURPOSE, formatVersion: FORMAT, scopeDigest: i.scopeDigest, contentDigest: i.contentDigest, keyId: i.keyId, generatedAt: i.generatedAt }), "utf8");
const ISO_UTC = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,9})?Z$/;
const isIso = (s) => typeof s === "string" && ISO_UTC.test(s) && !Number.isNaN(Date.parse(s));
const digestOf = (content, manifest, generatedAt) => sha256(canon({ content, manifest, generatedAt }));
const trustedMatch = (fp, trusted) => trusted.some((t) => { const n = String(t).replace(/\s+/g, "").toLowerCase(); return HEX.test(n) && n.length >= 32 && fp.startsWith(n); });

const BAD = (failures) => ({ ok: false, internalConsistency: false, signatureValid: false, issuerTrusted: false, failures, authenticity: "FAILED", fingerprint: null });
export function verifyEvidencePack(p, o = {}) {
  try { return inner(p, o); } catch { return BAD(["PACK_MALFORMED"]); }
}
function inner(p, o) {
  const failures = []; let authenticity = "FAILED"; let fingerprint = null;
  if (!p || typeof p !== "object" || p.schema !== SCHEMA || p.formatVersion !== FORMAT || p.purpose !== PURPOSE) return BAD(["PACK_SCHEMA_INVALID"]);
  const { scope, content, manifest, signature: sig } = p;
  if (!scope || !content || !manifest || !sig || typeof p.contentDigest !== "string") return BAD(["PACK_FIELDS_MISSING"]);
  try {
    if (scopeDigestOf(scope) !== scope.scopeDigest) failures.push("SCOPE_DIGEST_MISMATCH");
    if (!isIso(p.generatedAt)) failures.push("GENERATED_AT_INVALID");
    else if (digestOf(content, manifest, p.generatedAt) !== p.contentDigest) failures.push("CONTENT_DIGEST_MISMATCH");
  } catch { failures.push("CANONICALISATION_FAILED"); }
  const chain = content.chain;
  if (!chain || !Array.isArray(chain.decisions) || !Array.isArray(chain.assessments)) failures.push("CHAIN_SHAPE_INVALID");
  else {
    const { decisions, assessments } = chain;
    if (!manifest.counts || manifest.counts.decisions !== decisions.length || manifest.counts.assessments !== assessments.length) failures.push("MANIFEST_COUNT_MISMATCH");
    try {
      if (!manifest.sections || manifest.sections.decisionsDigest !== sha256(canon(decisions)) || manifest.sections.assessmentsDigest !== sha256(canon(assessments))) failures.push("SECTION_DIGEST_MISMATCH");
      if (canon(chain.currentDecision ?? null) !== canon(decisions.length ? decisions[decisions.length - 1] : null)) failures.push("DERIVED_VIEW_MISMATCH");
      if (canon(chain.currentAssessment ?? null) !== canon(assessments.length ? assessments[assessments.length - 1] : null)) failures.push("DERIVED_VIEW_MISMATCH");
    } catch { failures.push("CANONICALISATION_FAILED"); }
    decisions.forEach((d, i) => {
      if (d.sequence !== i + 1) failures.push(`LINEAGE_DECISION_SEQUENCE:${i}`);
      if ((d.supersedesId ?? null) !== (i === 0 ? null : decisions[i - 1].id)) failures.push(`LINEAGE_DECISION_LINK:${i}`);
      if (d.candidateId !== scope.chainKey) failures.push(`LINEAGE_DECISION_CHAIN:${i}`);
    });
    const ids = new Set(decisions.map((d) => d.id));
    assessments.forEach((a, i) => {
      if (a.version !== i + 1) failures.push(`LINEAGE_ASSESSMENT_VERSION:${i}`);
      if ((a.previousAssessmentId ?? null) !== (i === 0 ? null : assessments[i - 1].id)) failures.push(`LINEAGE_ASSESSMENT_LINK:${i}`);
      if (a.chainKey !== scope.chainKey) failures.push(`LINEAGE_ASSESSMENT_CHAIN:${i}`);
      if (a.ownerDecisionId != null && !ids.has(a.ownerDecisionId)) failures.push(`LINEAGE_DANGLING_DECISION_LINK:${i}`);
    });
  }
  const consistencyFailures = failures.length; let signatureValid = false, issuerTrusted = false;
  if (sig.status === "UNSIGNED") { authenticity = "NOT_SIGNED"; if (!o.allowUnsigned) failures.push("UNSIGNED_PACK"); }
  else if (sig.status === "SIGNED" && sig.alg === ALG && typeof sig.publicKey === "string" && typeof sig.value === "string" && HEX64.test(String(sig.fingerprint))) {
    let ok = false;
    if (sha256(sig.publicKey) !== sig.fingerprint) failures.push("KEY_FINGERPRINT_MISMATCH");
    else if (sha256(sig.publicKey).slice(0, 16) !== sig.keyId) failures.push("KEY_ID_MISMATCH");
    else {
      try { ok = cryptoVerify("sha256", message({ scopeDigest: scope.scopeDigest, contentDigest: p.contentDigest, keyId: sig.keyId, generatedAt: String(p.generatedAt) }), createPublicKey(sig.publicKey), Buffer.from(sig.value, "hex")); } catch { ok = false; }
      if (!ok) failures.push("SIGNATURE_INVALID");
    }
    if (ok) {
      signatureValid = true; fingerprint = sig.fingerprint;
      const t = o.trustedFingerprints;
      if (t && t.length > 0) { if (trustedMatch(sig.fingerprint, t)) { authenticity = "VERIFIED"; issuerTrusted = true; } else { authenticity = "FAILED"; failures.push("KEY_NOT_TRUSTED"); } }
      else authenticity = "UNVERIFIED_KEY_PROVENANCE";
    }
  } else failures.push("SIGNATURE_BLOCK_INVALID");
  return { ok: failures.length === 0, internalConsistency: consistencyFailures === 0, signatureValid, issuerTrusted, failures, authenticity: failures.length === 0 ? authenticity : authenticity === "NOT_SIGNED" ? "NOT_SIGNED" : "FAILED", fingerprint };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const args = process.argv.slice(2); const file = args.find((a) => !a.startsWith("--") && args[args.indexOf(a) - 1] !== "--trust");
  const trusted = args.flatMap((a, i) => (a === "--trust" && args[i + 1] ? [args[i + 1]] : []));
  if (!file) { console.error("usage: verify-evidence-pack.mjs <pack.json> [--trust <fingerprint>]... [--allow-unsigned]"); process.exit(2); }
  let pack; try { pack = JSON.parse(readFileSync(file, "utf8")); } catch { console.log(JSON.stringify({ ok: false, authenticity: "FAILED", fingerprint: null, failures: ["PACK_UNREADABLE"] })); process.exit(1); }
  const r = verifyEvidencePack(pack, { trustedFingerprints: trusted, allowUnsigned: args.includes("--allow-unsigned") });
  console.log(JSON.stringify(r)); process.exit(r.ok ? 0 : 1);
}
