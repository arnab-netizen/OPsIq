/**
 * Outcome-chain evidence pack — real-Postgres proof (decision -> execution source -> verification -> assessment history).
 * Exports a REAL persisted chain through the production service, verifies it offline with the dependency-free verifier,
 * proves tenant isolation, redaction of real actor ids, and that exactly one audit event is written per export.
 *
 * Requires TEST_WITH_DB=true and a migrated PostgreSQL. Self-skips otherwise.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { NextRequest } from "next/server";
import { ROLES } from "@/domain/constants/roles";
import { generateKeyPairSync, randomUUID } from "node:crypto";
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

// Acceptance path: the REAL route, REAL canonical enforcement, REAL service and DB. Only the session/policy fact is supplied
// (same pattern as solo-owner-verify-outcome.db.test.ts); everything downstream of authentication runs for real.
const caller = { actor: "", ws: "", role: ROLES.ADMIN_OR_PORTFOLIO_MANAGER as string, workspaceRole: "owner" as string, valid: true };
const policyFor = () => ({ userId: caller.actor, roles: [{ role: caller.role, scope: "workspace", scopeId: caller.ws }], engagementMemberships: [], workspaceRole: caller.workspaceRole });
const sessionFor = () => ({ user: { id: caller.actor, email: "t@example.com", name: "T", isActive: true }, sessionId: "s", expiresAt: new Date(Date.now() + 86_400_000) });
vi.mock("@/services/auth", () => ({
  getSessionFact: vi.fn(async () => (caller.valid ? { valid: true, session: sessionFor(), invalidReason: undefined } : { valid: false, session: null, invalidReason: "NO_SESSION" })),
  getSession: vi.fn(async () => (caller.valid ? sessionFor() : null)),
  getPolicyContextFact: vi.fn(async () => ({ valid: true, policy: policyFor(), invalidReason: undefined })),
  getPolicyContext: vi.fn(async () => policyFor()),
}));

// One service key for the whole file: the production signer caches its key pair per process, so every test here signs with this same key.
const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1", privateKeyEncoding: { type: "pkcs8", format: "pem" }, publicKeyEncoding: { type: "spki", format: "pem" } });
process.env.ASYMMETRIC_PRIVATE_KEY = privateKey;
process.env.ASYMMETRIC_PUBLIC_KEY = publicKey;
afterAll(() => { delete process.env.ASYMMETRIC_PRIVATE_KEY; delete process.env.ASYMMETRIC_PUBLIC_KEY; });
const deps = { now: () => NOW };
let A: Tenant;
let B: Tenant;

beforeAll(async () => {
  if (!SHOULD_RUN_DB_TESTS) return;
  A = await seedTenant();
  B = await seedTenant();
  // Real workspace + membership rows so canonical enforcement's membership lookup runs for real in the acceptance test.
  for (const t of [A, B]) {
    await db.workspace.create({ data: { id: t.ws, name: `EP ${t.ws}`, slug: `ep-${t.ws.slice(0, 8)}` } });
    await db.workspaceMembership.create({ data: { userId: t.actor, workspaceId: t.ws, role: "owner", isActive: true } });
    await db.userRoleAssignment.create({ data: { id: randomUUID(), userId: t.actor, role: ROLES.ADMIN_OR_PORTFOLIO_MANAGER, scope: "workspace", scopeId: t.ws, isActive: true } });
  }
});

describe.skipIf(!SHOULD_RUN_DB_TESTS)("[db] outcome-chain evidence pack", () => {
  it("exports a real decision->verification->assessment chain that verifies offline, redacts actors, is tenant-isolated and audited", async () => {
    {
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
    }
  });

  it("acceptance: an authenticated owner downloads the pack through the real HTTP route; it verifies offline; unauthenticated, wrong-tenant and invalid requests are refused", async () => {
    {
      const cyc = await seedFinanceCycle(A, { periodEnd: daysAgo(70), generatedAt: daysAgo(70) });
      const act = await seedFinanceAction(A, { cycleId: cyc.cycleId, status: "proposed" });
      await recordOwnerDecision(A.ws, A.actor, A.biz, { candidateId: act.candidateId, state: "ACCEPTED", ownerReason: "Acceptance run", contract: {} }, deps);
      await assessPersistedOwnerOutcome(A.ws, A.actor, A.biz, { candidateId: act.candidateId }, deps);
      const { GET } = await import("@/app/api/owner/businesses/[businessId]/outcome-chain/export/route");
      const get = async (biz: string, qs: string) => GET(new NextRequest(`https://example.com/api/owner/businesses/${biz}/outcome-chain/export${qs}`), { params: Promise.resolve({ businessId: biz }) });
      const asOwner = (ws: string, actor: string) => Object.assign(caller, { actor, ws, role: ROLES.ADMIN_OR_PORTFOLIO_MANAGER, workspaceRole: "owner", valid: true });
      const q = `?candidateId=${encodeURIComponent(act.candidateId)}`;
      const exportedBefore = await db.auditEvent.count({ where: { workspaceId: A.ws, eventName: "owner.outcome_evidence_pack_exported" } });

      asOwner(A.ws, A.actor);
      const ok = await get(A.biz, q);
      expect(ok.status).toBe(200);
      expect(ok.headers.get("cache-control")).toBe("no-store");
      expect(ok.headers.get("content-type")).toContain("application/json");
      const text = await ok.text();
      expect(text).not.toContain(A.actor);
      const fp = fingerprintOfPublicKeyPem(publicKey);
      const dir = mkdtempSync(join(tmpdir(), "evp-http-"));
      writeFileSync(join(dir, "download.json"), text);
      const cli = spawnSync("node", [resolve(process.cwd(), "scripts/verify-evidence-pack.mjs"), join(dir, "download.json"), "--trust", fp], { encoding: "utf8" });
      expect(cli.status).toBe(0);
      expect(JSON.parse(cli.stdout)).toMatchObject({ ok: true, internalConsistency: true, signatureValid: true, issuerTrusted: true, authenticity: "VERIFIED" });
      const pack = JSON.parse(text);
      expect(pack.scope).toMatchObject({ workspaceId: A.ws, businessId: A.biz, chainKey: act.candidateId });
      expect(pack.manifest.notIncluded.join(" ")).toMatch(/proof attachments/);
      expect(await db.auditEvent.count({ where: { workspaceId: A.ws, eventName: "owner.outcome_evidence_pack_exported" } })).toBe(exportedBefore + 1);

      // Refusals write no export audit event and leak nothing about existence.
      Object.assign(caller, { valid: false });
      expect([401, 403]).toContain((await get(A.biz, q)).status);
      asOwner(B.ws, B.actor);
      const cross = await get(A.biz, q); // another workspace asking for this business/chain
      expect(cross.status).toBe(404);
      expect(await cross.text()).not.toContain(act.candidateId.split(":")[2]);
      asOwner(A.ws, A.actor);
      expect((await get(A.bizB, q)).status).toBe(404); // same workspace, other business
      expect((await get(A.biz, "")).status).toBe(400); // neither reference
      expect((await get(A.biz, `${q}&processTaskKey=x`)).status).toBe(400); // both references
      expect((await get("not-a-uuid", q)).status).toBe(400);
      Object.assign(caller, { role: ROLES.VIEWER, workspaceRole: "none" });
      expect([401, 403, 404]).toContain((await get(A.biz, q)).status);
      expect(await db.auditEvent.count({ where: { workspaceId: A.ws, eventName: "owner.outcome_evidence_pack_exported" } })).toBe(exportedBefore + 1);
      expect(await db.auditEvent.count({ where: { workspaceId: B.ws, eventName: "owner.outcome_evidence_pack_exported" } })).toBe(0);
    }
  });
});
