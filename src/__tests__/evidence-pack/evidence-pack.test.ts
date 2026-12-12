import { describe, it, expect, vi, beforeAll } from "vitest";
import { generateKeyPairSync, sign as nodeSign } from "node:crypto";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
  buildEvidencePack, verifyEvidencePack, assertNoUnsupportedClaims, canonicalJson, sha256Hex, fingerprintOfPublicKeyPem, type PackSigner, type EvidencePack,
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

let signer: PackSigner;
let otherSigner: PackSigner;
const mkSigner = (): PackSigner => {
  const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1", privateKeyEncoding: { type: "pkcs8", format: "pem" }, publicKeyEncoding: { type: "spki", format: "pem" } });
  return { publicKeyPem: publicKey, sign: (m) => nodeSign("sha256", m, privateKey).toString("hex") };
};
const build = (s: PackSigner | null = signer): EvidencePack =>
  buildEvidencePack({ workspaceId: WS, businessId: BIZ, chainKey: KEY, chain: chainView(), generatedAt: "2026-12-12T12:00:00.000Z", signer: s, unsignedReason: "SIGNING_KEY_NOT_CONFIGURED" });
const clone = (p: EvidencePack): Loose => JSON.parse(JSON.stringify(p));
const redigest = (p: Loose) => { p.contentDigest = sha256Hex(canonicalJson({ content: p.content, manifest: p.manifest })); return p; };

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

  it("an unsigned pack is disclosed as NOT_SIGNED and fails when a signature is required", () => {
    const p = build(null);
    expect(p.signature).toEqual({ status: "UNSIGNED", reason: "SIGNING_KEY_NOT_CONFIGURED" });
    expect(verifyEvidencePack(p)).toMatchObject({ ok: true, authenticity: "NOT_SIGNED" });
    expect(verifyEvidencePack(p, { requireSigned: true }).failures).toContain("SIGNED_REQUIRED_BUT_UNSIGNED");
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
  const script = resolve(process.cwd(), "scripts/verify-evidence-pack.mjs");
  const write = (p: unknown) => { const f = join(mkdtempSync(join(tmpdir(), "evp-")), "pack.json"); writeFileSync(f, JSON.stringify(p)); return f; };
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
    const r3 = spawnSync("node", [script, write(build(null)), "--require-signed"], { encoding: "utf8" });
    expect(r3.status).toBe(1);
    expect(JSON.parse(r3.stdout).failures).toContain("SIGNED_REQUIRED_BUT_UNSIGNED");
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
