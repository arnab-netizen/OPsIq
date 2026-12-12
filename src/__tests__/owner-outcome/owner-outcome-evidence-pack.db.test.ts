/**
 * Outcome-chain evidence pack — real-Postgres proof (decision -> execution source -> verification -> assessment history).
 * Exports a REAL persisted chain through the production service, verifies it offline with the dependency-free verifier,
 * proves tenant isolation, redaction of real actor ids, and that exactly one audit event is written per export.
 *
 * Requires TEST_WITH_DB=true and a migrated PostgreSQL. Self-skips otherwise.
 */
import { describe, it, expect, beforeAll } from "vitest";
import { generateKeyPairSync } from "node:crypto";
import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { db } from "@/lib/db";
import { SHOULD_RUN_DB_TESTS } from "@/__tests__/test-helpers/db-test-gate";
import { NotFoundError } from "@/infra/errors";
import { recordOwnerDecision } from "@/services/owner-outcome/owner-decision.service";
import { assessPersistedOwnerOutcome } from "@/services/owner-outcome/owner-outcome-chain.service";
import { exportOwnerOutcomeChainEvidencePack } from "@/services/evidence-pack/outcome-chain-evidence-pack.service";
import { verifyEvidencePack, fingerprintOfPublicKeyPem } from "@/services/evidence-pack/evidence-pack";
import { NOW, daysAgo, seedFinanceAction, seedFinanceCycle, seedFinanceVerification, seedTenant, type Tenant } from "./outcome-db-fixtures";

const deps = { now: () => NOW };
let A: Tenant;
let B: Tenant;

beforeAll(async () => {
  if (!SHOULD_RUN_DB_TESTS) return;
  A = await seedTenant();
  B = await seedTenant();
});

describe.skipIf(!SHOULD_RUN_DB_TESTS)("[db] outcome-chain evidence pack", () => {
  it("exports a real decision->verification->assessment chain that verifies offline, redacts actors, is tenant-isolated and audited", async () => {
    const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1", privateKeyEncoding: { type: "pkcs8", format: "pem" }, publicKeyEncoding: { type: "spki", format: "pem" } });
    process.env.ASYMMETRIC_PRIVATE_KEY = privateKey;
    process.env.ASYMMETRIC_PUBLIC_KEY = publicKey;
    try {
      const cyc = await seedFinanceCycle(A, { periodEnd: daysAgo(70), generatedAt: daysAgo(70) });
      const act = await seedFinanceAction(A, { cycleId: cyc.cycleId, status: "proposed" });

      await recordOwnerDecision(A.ws, A.actor, A.biz, { candidateId: act.candidateId, state: "ACCEPTED", ownerReason: "Go ahead", contract: {} }, deps);
      const first = await assessPersistedOwnerOutcome(A.ws, A.actor, A.biz, { candidateId: act.candidateId }, deps);
      await recordOwnerDecision(A.ws, A.actor, A.biz, { candidateId: act.candidateId, state: "MODIFIED", ownerReason: "Scope narrowed", contract: { commitmentDescription: "Narrower commitment" } }, deps);
      // Execution then proof: the action completes and is independently measured, so the next assessment links the verification.
      await db.ownerFinanceAction.update({ where: { id: act.id }, data: { status: "completed", completedAt: daysAgo(30) } });
      await seedFinanceVerification(A, { actionId: act.id, before: 10, after: 14, direction: "up", target: null, verifiedAt: daysAgo(5) });
      const second = await assessPersistedOwnerOutcome(A.ws, A.actor, A.biz, { candidateId: act.candidateId }, deps);
      expect(first.assessment.version).toBe(1);
      expect(second.assessment.version).toBe(2);

      const pack = await exportOwnerOutcomeChainEvidencePack(A.ws, A.actor, A.biz, { candidateId: act.candidateId });
      const fp = fingerprintOfPublicKeyPem(publicKey);
      expect(verifyEvidencePack(pack, { trustedFingerprints: [fp] })).toMatchObject({ ok: true, authenticity: "VERIFIED", fingerprint: fp });

      const chain = pack.content.chain as { decisions: Array<Record<string, unknown>>; assessments: Array<Record<string, unknown>> };
      expect(chain.decisions.map((d) => d.decisionState)).toEqual(["ACCEPTED", "MODIFIED"]);
      expect(chain.decisions[1].supersedesId).toBe(chain.decisions[0].id);
      expect(chain.assessments.map((a) => a.version)).toEqual([1, 2]);
      expect(chain.assessments[1].ownerDecisionId).toBe(chain.decisions[1].id);
      expect(chain.assessments[1].systemAActionId).toBe(act.id);
      expect(chain.assessments[1].systemAVerificationId).not.toBeNull();
      expect(pack.manifest.counts).toEqual({ decisions: 2, assessments: 2 });

      // Real actor ids never leave: pseudonyms only; internal idempotency material omitted.
      const text = JSON.stringify(pack);
      expect(text).not.toContain(A.actor);
      expect(chain.decisions[0].decidedById).toBe("actor-1");
      expect(chain.decisions[1].decidedById).toBe("actor-1");
      const contentText = JSON.stringify(pack.content); // the manifest names omitted fields as a disclosure; the content must not carry them
      for (const f of ["requestFingerprint", "idempotencyKey", "assessmentFingerprint"]) expect(contentText).not.toContain(f);
      expect(pack.manifest.redaction).toMatchObject({ omittedFields: ["requestFingerprint", "idempotencyKey", "assessmentFingerprint"] });

      // Offline verifier (Node built-ins only) accepts the real pack and rejects an edited copy.
      const script = resolve(process.cwd(), "scripts/verify-evidence-pack.mjs");
      const dir = mkdtempSync(join(tmpdir(), "evp-db-"));
      writeFileSync(join(dir, "ok.json"), JSON.stringify(pack));
      expect(spawnSync("node", [script, join(dir, "ok.json"), "--trust", fp], { encoding: "utf8" }).status).toBe(0);
      const forged = JSON.parse(JSON.stringify(pack));
      forged.content.chain.decisions[0].ownerReason = "Edited after export";
      writeFileSync(join(dir, "bad.json"), JSON.stringify(forged));
      expect(spawnSync("node", [script, join(dir, "bad.json"), "--trust", fp], { encoding: "utf8" }).status).toBe(1);

      // Exactly one audit event for this export, carrying digests and counts only.
      const events = await db.auditEvent.findMany({ where: { workspaceId: A.ws, eventName: "owner.outcome_evidence_pack_exported" } });
      expect(events).toHaveLength(1);
      expect(events[0].actorId).toBe(A.actor);
      expect(JSON.stringify(events[0].payload)).toContain(pack.contentDigest);
      expect(JSON.stringify(events[0].payload)).not.toContain("Go ahead");

      // Tenant isolation: another workspace gets the uniform not-found and writes no audit event.
      await expect(exportOwnerOutcomeChainEvidencePack(B.ws, B.actor, B.biz, { candidateId: act.candidateId })).rejects.toBeInstanceOf(NotFoundError);
      expect(await db.auditEvent.count({ where: { workspaceId: B.ws, eventName: "owner.outcome_evidence_pack_exported" } })).toBe(0);
      // Another business in the SAME workspace is equally isolated.
      await expect(exportOwnerOutcomeChainEvidencePack(A.ws, A.actor, A.bizB, { candidateId: act.candidateId })).rejects.toBeInstanceOf(NotFoundError);
    } finally {
      delete process.env.ASYMMETRIC_PRIVATE_KEY;
      delete process.env.ASYMMETRIC_PUBLIC_KEY;
    }
  });
});
