import { describe, it, expect, vi, beforeAll } from "vitest";
import { generateKeyPairSync, sign as nodeSign } from "node:crypto";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
  buildEvidencePack, verifyEvidencePack, assertNoUnsupportedClaims, canonicalJson, contentDigestOf, sha256Hex, keyIdOfPublicKeyPem, fingerprintOfPublicKeyPem, type PackSigner, type EvidencePack,
} from "@/services/evidence-pack/evidence-pack";

const ACTOR_A = "11111111-1111-4111-8111-111111111111";
const ACTOR_B = "22222222-2222-4222-8222-222222222222";
// JSON-shaped fixture access without the `any` keyword.
type Loose = ReturnType<typeof JSON.parse>;
const WS = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const BIZ = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const KEY = "domain_action:finance:cccccccc-cccc-4ccc-8ccc-cccccccccccc";

const dec = (i: number, prev: string | null) => ({
  id: `d${i}`, workspaceId: WS, businessId: BIZ, candidateId: KEY, sequence: i, supersedesId: prev, decisionState: i === 1 ? "ACCEPTED" : "MODIFIED",
  decidedById: i === 1 ? ACTOR_A : ACTOR_B, decidedAt: new Date("2026-12-01T10:00:00Z"), ownerReason: "free text kept as recorded",
  requestFingerprint: "internal-fp", idempotencyKey: "idem-1", recommendationSnapshot: { code: "X", nested: { a: 1 } },
});
const ass = (i: number, prev: string | null, decisionId: string) => ({
  id: `a${i}`, workspaceId: WS, businessId: BIZ, chainKey: KEY, version: i, previousAssessmentId: prev, ownerDecisionId: decisionId,
  assessedById: ACTOR_A, assessedAt: new Date("2026-12-05T10:00:00Z"), measurementResult: "MEASURED", assessmentFingerprint: "internal-afp", inputSnapshot: { v: [1, 2] },
});
const chainView = () => {
  const decisions = [dec(1, null), dec(2, "d1")];
  const assessments = [ass(1, null, "d1"), ass(2, "a1", "d2")];
  return { chainKey: KEY, businessId: BIZ, decisions, currentDecision: decisions[1], commitment: null, assessments, currentAssessment: assessments[1] };
};

const script = resolve(process.cwd(), "scripts/verify-evidence-pack.mjs");
const write = (p: unknown) => { const f = join(mkdtempSync(join(tmpdir(), "evp-")), "pack.json"); writeFileSync(f, JSON.stringify(p)); return f; };
let signer: PackSigner;
let otherSigner: PackSigner;
const mkSigner = (): PackSigner => {
  const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1", privateKeyEncoding: { type: "pkcs8", format: "pem" }, publicKeyEncoding: { type: "spki", format: "pem" } });
  return { publicKeyPem: publicKey, sign: (m) => nodeSign("sha256", m, privateKey).toString("hex") };
};
const build = (s: PackSigner | null = signer): EvidencePack =>
  buildEvidencePack({ workspaceId: WS, businessId: BIZ, chainKey: KEY, chain: chainView(), generatedAt: "2026-12-12T12:00:00.000Z", signer: s, unsignedReason: "SIGNING_KEY_NOT_CONFIGURED" });
const clone = (p: EvidencePack): Loose => JSON.parse(JSON.stringify(p));
const redigest = (p: Loose) => { p.contentDigest = contentDigestOf(p.content, p.manifest, p.generatedAt); return p; };

beforeAll(() => { signer = mkSigner(); otherSigner = mkSigner(); });

describe("evidence pack — build and verify", () => {
  it("a signed pack verifies; provenance is UNVERIFIED without a trusted fingerprint and VERIFIED with one", () => {
    const p = build();
    expect(p.signature.status).toBe("SIGNED");
    const r = verifyEvidencePack(p);
    expect(r).toMatchObject({ ok: true, authenticity: "UNVERIFIED_KEY_PROVENANCE" });
    const fp = fingerprintOfPublicKeyPem(signer.publicKeyPem);
    expect(verifyEvidencePack(p, { trustedFingerprints: [fp] })).toMatchObject({ ok: true, authenticity: "VERIFIED", fingerprint: fp });
    expect(verifyEvidencePack(p, { trustedFingerprints: [fp.slice(0, 32)] }).authenticity).toBe("VERIFIED");
    expect(verifyEvidencePack(p, { trustedFingerprints: [fp.slice(0, 8)] }).ok).toBe(false);
  });

  it("a key that is not in the trusted set fails even though its own signature is valid", () => {
    const r = verifyEvidencePack(build(otherSigner), { trustedFingerprints: [fingerprintOfPublicKeyPem(signer.publicKeyPem)] });
    expect(r.ok).toBe(false);
    expect(r.failures).toContain("KEY_NOT_TRUSTED");
  });

  it("editing any exported content is detected (digest), and re-digesting without re-signing is detected (signature)", () => {
    const p = clone(build());
    p.content.chain.assessments[1].measurementResult = "FORGED";
    expect(verifyEvidencePack(p).failures).toContain("CONTENT_DIGEST_MISMATCH");
    redigest(p);
    const r = verifyEvidencePack(p);
    expect(r.ok).toBe(false);
    expect(r.failures).toContain("SIGNATURE_INVALID");
    expect(r.failures).toContain("SECTION_DIGEST_MISMATCH");
  });

  it("scope is bound: moving the pack to another business/workspace breaks the scope digest and the signature", () => {
    const p = clone(build());
    p.scope.businessId = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
    expect(verifyEvidencePack(p).failures).toContain("SCOPE_DIGEST_MISMATCH");
  });

  it("purpose separation: a signature of the same digest made by the same key for another purpose does not verify", () => {
    const p = clone(build());
    // Same key, same content digest, but signed as a bare digest (how a decision hash is signed): no purpose, scope or key-id binding.
    p.signature.value = signer.sign(Buffer.from(p.contentDigest, "utf8"));
    expect(verifyEvidencePack(p).failures).toContain("SIGNATURE_INVALID");
    // and a re-labelled key id / fingerprint cannot be swapped in
    const q = clone(build());
    q.signature.keyId = "0000000000000000";
    expect(verifyEvidencePack(q).failures).toContain("KEY_ID_MISMATCH");
    const r = clone(build());
    r.signature.fingerprint = "f".repeat(64);
    expect(verifyEvidencePack(r).failures).toContain("KEY_FINGERPRINT_MISMATCH");
  });

  it("lineage: a removed middle record, a broken link or a dangling decision reference is rejected even when re-digested", () => {
    const p = clone(build());
    p.content.chain.decisions.splice(0, 1);
    p.manifest.counts.decisions = 1;
    p.manifest.sections.decisionsDigest = sha256Hex(canonicalJson(p.content.chain.decisions));
    redigest(p);
    const f = verifyEvidencePack(p).failures;
    expect(f).toContain("LINEAGE_DECISION_SEQUENCE:0");
    expect(f.some((x) => x.startsWith("LINEAGE_DANGLING_DECISION_LINK"))).toBe(true);
    const q = clone(build());
    q.content.chain.assessments[1].previousAssessmentId = "nope";
    expect(verifyEvidencePack(q).failures).toContain("CONTENT_DIGEST_MISMATCH");
  });

  it("an unsigned pack is disclosed as NOT_SIGNED and FAILS by default; consistency-only needs an explicit opt-in", () => {
    const p = build(null);
    expect(p.signature).toEqual({ status: "UNSIGNED", reason: "SIGNING_KEY_NOT_CONFIGURED" });
    expect(verifyEvidencePack(p)).toMatchObject({ ok: false, authenticity: "NOT_SIGNED", internalConsistency: true, signatureValid: false, issuerTrusted: false });
    expect(verifyEvidencePack(p).failures).toContain("UNSIGNED_PACK");
    expect(verifyEvidencePack(p, { allowUnsigned: true })).toMatchObject({ ok: true, authenticity: "NOT_SIGNED", signatureValid: false, issuerTrusted: false });
  });
});

describe("evidence pack — generatedAt is cryptographically bound", () => {
  it("changing the export timestamp invalidates a signed pack, even after the content digest is recomputed", () => {
    const p = clone(build());
    p.generatedAt = "2026-12-13T12:00:00.000Z";
    expect(verifyEvidencePack(p).failures).toContain("CONTENT_DIGEST_MISMATCH");
    redigest(p); // attacker recomputes the digest: the signature (which names generatedAt) must still fail
    const r = verifyEvidencePack(p);
    expect(r.failures).toEqual(["SIGNATURE_INVALID"]);
    expect(r).toMatchObject({ ok: false, internalConsistency: true, signatureValid: false, issuerTrusted: false });
  });
  it("changing the timestamp of an unsigned pack is still detected by the content digest", () => {
    const p = clone(build(null));
    p.generatedAt = "2026-12-13T12:00:00.000Z";
    expect(verifyEvidencePack(p, { allowUnsigned: true })).toMatchObject({ ok: false, internalConsistency: false });
    expect(verifyEvidencePack(p, { allowUnsigned: true }).failures).toContain("CONTENT_DIGEST_MISMATCH");
  });
  it("a missing, non-ISO or non-UTC timestamp is rejected at build and at verify", () => {
    for (const bad of ["", "yesterday", "2026-12-12 12:00:00", "2026-12-12T12:00:00+02:00", "2026-13-45T99:00:00Z"]) {
      expect(() => buildEvidencePack({ workspaceId: WS, businessId: BIZ, chainKey: KEY, chain: chainView(), generatedAt: bad, signer, unsignedReason: "x" })).toThrow("EVIDENCE_PACK_GENERATED_AT_INVALID");
    }
    const p = clone(build());
    delete p.generatedAt;
    expect(verifyEvidencePack(p).failures).toContain("GENERATED_AT_INVALID");
    p.generatedAt = 1765540800000;
    expect(verifyEvidencePack(p).ok).toBe(false);
  });
  it("the offline verifier agrees on a timestamp change", () => {
    const p = clone(build());
    p.generatedAt = "2026-12-13T12:00:00.000Z";
    redigest(p);
    const r = spawnSync("node", [script, write(p)], { encoding: "utf8" });
    expect(r.status).toBe(1);
    expect(JSON.parse(r.stdout).failures).toEqual(["SIGNATURE_INVALID"]);
  });
});

describe("evidence pack — canonicalisation of special property names", () => {
  const evil = () => JSON.parse('{"__proto__":{"admin":true},"constructor":{"prototype":1},"toString":"x","hasOwnProperty":2,"a":1}');
  it("keeps __proto__, constructor and other special names as ordinary integrity-covered fields", () => {
    const c = canonicalJson(evil());
    expect(c).toContain('"__proto__":{"admin":true}');
    expect(c).toContain('"constructor":{"prototype":1}');
    expect(canonicalJson(JSON.parse('{"__proto__":{"admin":false},"a":1}'))).not.toBe(canonicalJson(JSON.parse('{"__proto__":{"admin":true},"a":1}')));
    expect(canonicalJson(JSON.parse('{"__proto__":1}'))).not.toBe(canonicalJson({}));
    expect(({} as Loose).admin).toBeUndefined(); // no prototype pollution from canonicalisation
  });
  it("a pack whose exported record carries a __proto__ field verifies, and altering that field is detected", () => {
    const chain = chainView();
    chain.decisions[0].recommendationSnapshot = evil();
    const p = buildEvidencePack({ workspaceId: WS, businessId: BIZ, chainKey: KEY, chain, generatedAt: "2026-12-12T12:00:00.000Z", signer, unsignedReason: "x" });
    const json = JSON.stringify(p);
    expect(json).toContain('"__proto__":{"admin":true}'); // present in the exported content, not silently dropped
    expect(verifyEvidencePack(JSON.parse(json))).toMatchObject({ ok: true });
    const t = JSON.parse(json.replace('"admin":true', '"admin":false'));
    expect(verifyEvidencePack(t).failures).toContain("CONTENT_DIGEST_MISMATCH");
    const gone = JSON.parse(json);
    delete Object.getOwnPropertyDescriptor(gone.content.chain.decisions[0].recommendationSnapshot, "__proto__")?.value;
    Object.defineProperty(gone.content.chain.decisions[0].recommendationSnapshot, "__proto__", { value: { admin: false }, enumerable: true, configurable: true, writable: true });
    expect(verifyEvidencePack(gone).failures).toContain("CONTENT_DIGEST_MISMATCH");
    const r = spawnSync("node", [script, write(JSON.parse(json))], { encoding: "utf8" });
    expect(r.status).toBe(0);
  });
});

describe("evidence pack — verification truth (consistency, signature, issuer are separate)", () => {
  const fp = () => fingerprintOfPublicKeyPem(signer.publicKeyPem);
  it("reports the three layers independently", () => {
    const p = build();
    expect(verifyEvidencePack(p)).toMatchObject({ ok: true, internalConsistency: true, signatureValid: true, issuerTrusted: false, authenticity: "UNVERIFIED_KEY_PROVENANCE" });
    expect(verifyEvidencePack(p, { trustedFingerprints: [fp()] })).toMatchObject({ ok: true, internalConsistency: true, signatureValid: true, issuerTrusted: true, authenticity: "VERIFIED" });
    expect(verifyEvidencePack(build(otherSigner), { trustedFingerprints: [fp()] })).toMatchObject({ ok: false, internalConsistency: true, signatureValid: true, issuerTrusted: false, authenticity: "FAILED" });
  });
  it("signature stripping and unsigned downgrade never look authenticated", () => {
    const stripped = clone(build());
    stripped.signature = { status: "UNSIGNED", reason: "SIGNING_KEY_NOT_CONFIGURED" };
    const r = verifyEvidencePack(stripped, { trustedFingerprints: [fp()] });
    expect(r).toMatchObject({ ok: false, authenticity: "NOT_SIGNED", signatureValid: false, issuerTrusted: false });
    expect(r.failures).toContain("UNSIGNED_PACK");
    const removed = clone(build());
    delete removed.signature;
    expect(verifyEvidencePack(removed).ok).toBe(false);
    const empty = clone(build());
    empty.signature = {};
    expect(verifyEvidencePack(empty)).toMatchObject({ ok: false, authenticity: "FAILED" });
    expect(verifyEvidencePack(build(null), { trustedFingerprints: [fp()], allowUnsigned: true })).toMatchObject({ authenticity: "NOT_SIGNED", issuerTrusted: false, signatureValid: false });
  });
  it("mismatched key material is rejected: swapped key with matching fingerprint, swapped key with stale fingerprint, relabelled ids", () => {
    const swappedConsistent = clone(build());
    swappedConsistent.signature.publicKey = otherSigner.publicKeyPem;
    swappedConsistent.signature.fingerprint = fingerprintOfPublicKeyPem(otherSigner.publicKeyPem);
    swappedConsistent.signature.keyId = keyIdOfPublicKeyPem(otherSigner.publicKeyPem);
    expect(verifyEvidencePack(swappedConsistent, { trustedFingerprints: [fingerprintOfPublicKeyPem(otherSigner.publicKeyPem)] })).toMatchObject({ ok: false, signatureValid: false, issuerTrusted: false });
    expect(verifyEvidencePack(swappedConsistent).failures).toContain("SIGNATURE_INVALID");
    const swappedStale = clone(build());
    swappedStale.signature.publicKey = otherSigner.publicKeyPem;
    expect(verifyEvidencePack(swappedStale).failures).toContain("KEY_FINGERPRINT_MISMATCH");
    const badId = clone(build());
    badId.signature.keyId = "0".repeat(16);
    expect(verifyEvidencePack(badId).failures).toContain("KEY_ID_MISMATCH");
  });
  it("malformed packs fail closed and never throw", () => {
    const base = () => clone(build());
    const cases: unknown[] = [
      null, undefined, 42, "pack", [], {}, { schema: "opsiq.evidence-pack/1" },
      { ...base(), scope: null }, { ...base(), content: [] }, { ...base(), manifest: "x" }, { ...base(), contentDigest: 7 },
      (() => { const p = base(); p.content.chain.decisions = [null]; return p; })(),
      (() => { const p = base(); p.content.chain.decisions = "no"; return p; })(),
      (() => { const p = base(); p.content.chain = null; return p; })(),
      (() => { const p = base(); p.signature = { status: "SIGNED" }; return p; })(),
      (() => { const p = base(); p.signature.value = "zz-not-hex"; return p; })(),
      (() => { const p = base(); p.signature.alg = "RSA"; return p; })(),
      (() => { const p = base(); p.signature.status = "MAYBE"; return p; })(),
      (() => { const p = base(); p.signature.publicKey = "-----BEGIN PUBLIC KEY-----\nnope\n-----END PUBLIC KEY-----"; return p; })(),
    ];
    for (const c of cases) {
      let r: ReturnType<typeof verifyEvidencePack> | undefined;
      expect(() => { r = verifyEvidencePack(c, { trustedFingerprints: [fp()] }); }).not.toThrow();
      // Layers are independent (a stale digest can still carry a valid signature), but the overall verdict and authenticity never succeed.
      expect(r).toMatchObject({ ok: false, authenticity: "FAILED" });
    }
  });
  it("the offline verifier fails closed on unreadable and malformed files", () => {
    const f = join(mkdtempSync(join(tmpdir(), "evp-")), "bad.json"); writeFileSync(f, "{not json");
    const r = spawnSync("node", [script, f], { encoding: "utf8" });
    expect(r.status).toBe(1);
    expect(JSON.parse(r.stdout).failures).toEqual(["PACK_UNREADABLE"]);
    const m = clone(build()); m.content.chain.decisions = [null];
    const r2 = spawnSync("node", [script, write(m)], { encoding: "utf8" });
    expect(r2.status).toBe(1);
    expect(JSON.parse(r2.stdout)).toMatchObject({ ok: false, internalConsistency: false, signatureValid: false, issuerTrusted: false });
  });
});

describe("evidence pack — redaction, scope and claims", () => {
  it("pseudonymises actors consistently, drops internal fields, keeps free text, and discloses all of it", () => {
    const p = build();
    const text = JSON.stringify(p);
    expect(text).not.toContain(ACTOR_A);
    expect(text).not.toContain(ACTOR_B);
    expect(text).not.toContain("internal-fp");
    expect(text).not.toContain("idem-1");
    expect(text).not.toContain("internal-afp");
    const c = p.content.chain as Loose;
    expect(c.decisions[0].decidedById).toBe("actor-1");
    expect(c.decisions[1].decidedById).toBe("actor-2");
    expect(c.assessments[0].assessedById).toBe("actor-1");
    expect(c.decisions[0].ownerReason).toBe("free text kept as recorded");
    expect(c.currentDecision).toEqual(c.decisions[1]);
    const red = p.manifest.redaction as Loose;
    expect(red.omittedFields).toEqual(["requestFingerprint", "idempotencyKey", "assessmentFingerprint"]);
    expect(red.actorIdentifiers).toContain("2 distinct");
  });

  it("states coverage and what is not included or proven", () => {
    const m = build().manifest as Loose;
    expect(m.counts).toEqual({ decisions: 2, assessments: 2 });
    expect(m.lineage).toEqual({ decisionSequences: [1, 2], assessmentVersions: [1, 2] });
    expect(m.notIncluded.join(" ")).toMatch(/proof attachments/);
    expect(m.claims.doesNotProve.join(" ")).toMatch(/compliance/);
  });

  it("the unsupported-claims guard rejects assurance language and the generated pack contains none", () => {
    expect(() => assertNoUnsupportedClaims("This export is SOC 2 certified")).toThrow(/UNSUPPORTED_CLAIM/);
    expect(() => assertNoUnsupportedClaims("fully compliant and guaranteed")).toThrow(/UNSUPPORTED_CLAIM/);
    expect(() => assertNoUnsupportedClaims("integrity and key origin only")).not.toThrow();
    const m = build().manifest as Loose;
    expect(() => assertNoUnsupportedClaims(m.completeness, ...m.claims.proves)).not.toThrow();
  });
});

describe("offline verifier script (Node built-ins only) agrees with the service verifier", () => {
  it("verifies a valid pack and reports provenance like the service", () => {
    const p = build();
    const fp = fingerprintOfPublicKeyPem(signer.publicKeyPem);
    const out = JSON.parse(execFileSync("node", [script, write(p), "--trust", fp], { encoding: "utf8" }));
    expect(out).toMatchObject({ ok: true, authenticity: "VERIFIED", fingerprint: fp });
    const weak = JSON.parse(execFileSync("node", [script, write(p)], { encoding: "utf8" }));
    expect(weak.authenticity).toBe("UNVERIFIED_KEY_PROVENANCE");
  });
  it("exits non-zero with the same failure codes on tampering, wrong trust and required-signature violations", () => {
    const t = clone(build());
    t.content.chain.decisions[0].ownerReason = "edited";
    const r1 = spawnSync("node", [script, write(t)], { encoding: "utf8" });
    expect(r1.status).toBe(1);
    expect(JSON.parse(r1.stdout).failures).toEqual(verifyEvidencePack(t).failures);
    const r2 = spawnSync("node", [script, write(build()), "--trust", "a".repeat(64)], { encoding: "utf8" });
    expect(r2.status).toBe(1);
    expect(JSON.parse(r2.stdout).failures).toContain("KEY_NOT_TRUSTED");
    const r3 = spawnSync("node", [script, write(build(null))], { encoding: "utf8" });
    expect(r3.status).toBe(1);
    expect(JSON.parse(r3.stdout).failures).toContain("UNSIGNED_PACK");
    const r4 = spawnSync("node", [script, write(build(null)), "--allow-unsigned"], { encoding: "utf8" });
    expect(r4.status).toBe(0);
    expect(JSON.parse(r4.stdout)).toMatchObject({ authenticity: "NOT_SIGNED", signatureValid: false, issuerTrusted: false });
  });
});

describe("export service — scoped read, signing with the existing service key, audit event", () => {
  it("signs with the existing ASYMMETRIC key, verifies offline, and emits one audit event with digests only", async () => {
    vi.resetModules();
    const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1", privateKeyEncoding: { type: "pkcs8", format: "pem" }, publicKeyEncoding: { type: "spki", format: "pem" } });
    process.env.ASYMMETRIC_PRIVATE_KEY = privateKey;
    process.env.ASYMMETRIC_PUBLIC_KEY = publicKey;
    const emit = vi.fn(async () => undefined);
    const getChain = vi.fn(async () => chainView());
    vi.doMock("@/infra/audit", () => ({ emitAuditEvent: emit }));
    vi.doMock("@/services/owner-outcome/owner-outcome-chain.service", () => ({ getOwnerOutcomeChain: getChain }));
    const { exportOwnerOutcomeChainEvidencePack } = await import("@/services/evidence-pack/outcome-chain-evidence-pack.service");
    const pack = await exportOwnerOutcomeChainEvidencePack(WS, ACTOR_A, BIZ, { candidateId: KEY });
    expect(getChain).toHaveBeenCalledWith(WS, BIZ, { candidateId: KEY });
    expect(pack.signature.status).toBe("SIGNED");
    expect(verifyEvidencePack(pack, { trustedFingerprints: [fingerprintOfPublicKeyPem(publicKey)] })).toMatchObject({ ok: true, authenticity: "VERIFIED" });
    expect(emit).toHaveBeenCalledTimes(1);
    const evt = (emit.mock.calls[0] as Loose[])[0];
    expect(evt).toMatchObject({ eventName: "owner.outcome_evidence_pack_exported", workspaceId: WS, actorId: ACTOR_A, visibility: "internal" });
    expect(JSON.stringify(evt.payload)).not.toContain("free text kept as recorded");
    expect(evt.payload).toMatchObject({ contentDigest: pack.contentDigest, signed: true, decisions: 2, assessments: 2 });
    delete process.env.ASYMMETRIC_PRIVATE_KEY; delete process.env.ASYMMETRIC_PUBLIC_KEY;
    vi.doUnmock("@/infra/audit"); vi.doUnmock("@/services/owner-outcome/owner-outcome-chain.service");
  });

  it("a foreign/unknown chain fails closed with no pack and no audit event", async () => {
    vi.resetModules();
    const emit = vi.fn(async () => undefined);
    vi.doMock("@/infra/audit", () => ({ emitAuditEvent: emit }));
    vi.doMock("@/services/owner-outcome/owner-outcome-chain.service", () => ({ getOwnerOutcomeChain: vi.fn(async () => { throw new Error("NOT_FOUND"); }) }));
    const { exportOwnerOutcomeChainEvidencePack } = await import("@/services/evidence-pack/outcome-chain-evidence-pack.service");
    await expect(exportOwnerOutcomeChainEvidencePack(WS, ACTOR_A, BIZ, { candidateId: KEY })).rejects.toThrow("NOT_FOUND");
    expect(emit).not.toHaveBeenCalled();
    vi.doUnmock("@/infra/audit"); vi.doUnmock("@/services/owner-outcome/owner-outcome-chain.service");
  });
});
