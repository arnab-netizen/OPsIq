import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
// @ts-expect-error -- plain ESM script module (no declaration file); shape is asserted by the tests below
import { evaluateBackupHealth, runWatchdog, formatReport, productionProvenance, DEFAULT_POLICY } from "../../../scripts/lib/backup-health.mjs";

const NOW = Date.parse("2027-01-10T12:00:00Z");
const H = 3_600_000;
const D = 24 * H;
type Policy = { backupWorkflow: string; rehearsalWorkflow: string; backupJob: string; backupStep: string; rehearsalJob: string; rehearsalStep: string };
type Finding = { severity: string; code: string };
type Job = { name: string; conclusion?: string; steps: Array<{ name: string; conclusion?: string }> };
type EvidenceEntry = { onDefaultBranch?: boolean; jobs?: Job[] };
type Picture = {
  now: number;
  workflows: Record<string, { state?: string; error?: string }>;
  runs: Record<string, Array<ReturnType<typeof mkRun>> | undefined>;
  evidence: Record<string, Record<string, EvidenceEntry>>;
  restoreAttestationAt: string | null;
  policy?: Record<string, number>;
};
const P = DEFAULT_POLICY as Policy;
const BK = P.backupWorkflow as string;
const RH = P.rehearsalWorkflow as string;

const mkRun = (id: number, hoursAgo: number, over: Record<string, unknown> = {}) => ({
  id, status: "completed", conclusion: "success", created_at: new Date(NOW - hoursAgo * H).toISOString(),
  event: "schedule", head_branch: "main", head_sha: `sha${id}`, path: `.github/workflows/${id % 2 === 0 ? RH : BK}`, ...over,
});
const goodJobs = (file: string, stepConclusion = "success"): Job[] => [{ name: file === BK ? P.backupJob : P.rehearsalJob, conclusion: "success", steps: [{ name: file === BK ? P.backupStep : P.rehearsalStep, conclusion: stepConclusion }] }];
const ev = (file: string, id: number, over: EvidenceEntry = {}) => ({ [String(id)]: { onDefaultBranch: true, jobs: goodJobs(file), ...over } });
const ATTEST = new Date(NOW - 10 * D).toISOString();

/** A fully healthy production picture: a backup 5 h old, a ciphertext verification 10 days old, a recent owner attestation. */
function healthy(): Picture {
  return {
    now: NOW,
    workflows: { [BK]: { state: "active" }, [RH]: { state: "active" } },
    runs: { [BK]: [mkRun(1, 5, { path: `.github/workflows/${BK}` })], [RH]: [mkRun(2, 10 * 24, { path: `.github/workflows/${RH}`, event: "workflow_dispatch" })] },
    evidence: { [BK]: ev(BK, 1), [RH]: ev(RH, 2) },
    restoreAttestationAt: ATTEST as string | null,
  };
}
const codes = (r: { findings: Finding[] }, sev?: string) => r.findings.filter((f) => !sev || f.severity === sev).map((f) => f.code).sort();

describe("RPO breach threshold (24 h) is distinct from the retry window (early warning BEFORE the breach)", () => {
  const withAge = (hours: number) => { const i = healthy(); i.runs[BK] = [mkRun(1, hours, { path: `.github/workflows/${BK}` })]; return i; };
  it("CURRENT and OK while the recovery point is younger than the retry-window opening (18 h)", () => {
    const r = evaluateBackupHealth(withAge(17.9));
    expect(r.verdict).toBe("OK");
    expect(r.view.backupWorkflow).toBe("CURRENT");
  });
  it("18 h to 24 h is LATE: WARN inside the retry window, NOT a breach", () => {
    const r = evaluateBackupHealth(withAge(18.1));
    expect(r.verdict).toBe("WARN");
    expect(codes(r)).toContain("BACKUP_LATE_RETRY_WINDOW");
    expect(codes(r)).not.toContain("RPO_BREACHED");
    expect(evaluateBackupHealth(withAge(24)).view.backupWorkflow).toBe("LATE"); // exactly at the threshold is not yet a breach
  });
  it("beyond 24 h is an RPO breach (FAIL); the retry window never extends the threshold", () => {
    const r = evaluateBackupHealth(withAge(24.01));
    expect(r.verdict).toBe("FAIL");
    expect(codes(r, "FAIL")).toContain("RPO_BREACHED");
    expect(r.view.backupWorkflow).toBe("RPO_BREACHED");
    const relaxed = evaluateBackupHealth({ ...withAge(24.01), policy: { retryWindowHours: 12 } });
    expect(codes(relaxed, "FAIL")).toContain("RPO_BREACHED"); // a longer retry window moves only the WARN point
  });
});

describe("workflow success, backup integrity and verified recoverability are three different claims", () => {
  it("a successful backup run alone is never OK: integrity is NONE and recoverability UNVERIFIED", () => {
    const i = healthy();
    i.runs[RH] = []; i.evidence[RH] = {}; i.restoreAttestationAt = null;
    const r = evaluateBackupHealth(i);
    expect(r.view).toEqual({ backupWorkflow: "CURRENT", backupIntegrity: "NONE", recoverability: "UNVERIFIED" });
    expect(r.verdict).toBe("FAIL");
    expect(codes(r)).toEqual(expect.arrayContaining(["INTEGRITY_NEVER_VERIFIED", "RECOVERABILITY_UNVERIFIED"]));
  });
  it("workflow + integrity without an owner attestation is WARN, not OK: recoverability is never inferred from a workflow", () => {
    const i = healthy();
    i.restoreAttestationAt = null;
    const r = evaluateBackupHealth(i);
    expect(r.verdict).toBe("WARN");
    expect(r.view).toEqual({ backupWorkflow: "CURRENT", backupIntegrity: "VERIFIED", recoverability: "UNVERIFIED" });
    expect(formatReport(r)).toMatch(/RECOVERABILITY=UNVERIFIED/);
  });
  it("OK requires all three: current production backup, recent ciphertext verification, recent owner-attested restore", () => {
    const r = evaluateBackupHealth(healthy());
    expect(r).toMatchObject({ verdict: "OK", view: { backupWorkflow: "CURRENT", backupIntegrity: "VERIFIED", recoverability: "VERIFIED" } });
  });
  it("a stale or future-dated attestation does not verify recoverability", () => {
    const stale = healthy(); stale.restoreAttestationAt = new Date(NOW - 96 * D).toISOString();
    expect(evaluateBackupHealth(stale).view.recoverability).toBe("STALE");
    const future = healthy(); future.restoreAttestationAt = new Date(NOW + D).toISOString();
    expect(evaluateBackupHealth(future).view.recoverability).toBe("UNVERIFIED");
    const junk = healthy(); junk.restoreAttestationAt = "not-a-date";
    expect(evaluateBackupHealth(junk).view.recoverability).toBe("UNVERIFIED");
  });
  it("ciphertext verification older than 35 days is STALE (FAIL)", () => {
    const i = healthy(); i.runs[RH] = [mkRun(2, 36 * 24, { path: `.github/workflows/${RH}` })];
    const r = evaluateBackupHealth(i);
    expect(r.view.backupIntegrity).toBe("STALE");
    expect(codes(r, "FAIL")).toContain("INTEGRITY_STALE");
  });
});

describe("non-production successes can never satisfy production backup health", () => {
  const cases: Array<[string, Record<string, unknown>, EvidenceEntry]> = [
    ["a run from a feature branch", { head_branch: "claude/anything" }, {}],
    ["a pull_request / push / other event", { event: "push" }, {}],
    ["a fork run", { head_repository_full_name: "mallory/OPsIq", repository_full_name: "arnab-netizen/OPsIq" }, {}],
    ["a run whose commit is not on main", {}, { onDefaultBranch: false }],
    ["a run whose commit ancestry could not be established", {}, { onDefaultBranch: undefined }],
    ["a different workflow file", { path: ".github/workflows/scheduled-backup.yml" }, {}],
    ["a green run whose real backup step was SKIPPED", {}, { jobs: goodJobs(BK, "skipped") }],
    ["a green run with no backup job at all", {}, { jobs: [] }],
    ["a green run whose backup step is missing", {}, { jobs: [{ name: P.backupJob, steps: [] }] }],
  ];
  it.each(cases)("%s is ignored and the backup is reported as never having succeeded", (_label, runOver, evOver) => {
    const i = healthy();
    i.runs[BK] = [mkRun(1, 2, { path: `.github/workflows/${BK}`, ...runOver })];
    i.evidence[BK] = ev(BK, 1, evOver);
    const r = evaluateBackupHealth(i);
    expect(codes(r, "FAIL")).toContain("BACKUP_NEVER_SUCCEEDED");
    expect(codes(r, "INFO")).toContain("BACKUP_NON_PRODUCTION_SUCCESS_IGNORED");
    expect(r.verdict).toBe("FAIL");
    expect(r.view.backupWorkflow).toBe("NONE");
  });
  it("a legitimate older production success still counts when a newer non-production success exists", () => {
    const i = healthy();
    i.runs[BK] = [mkRun(3, 1, { head_branch: "claude/x", path: `.github/workflows/${BK}` }), mkRun(1, 20, { path: `.github/workflows/${BK}` })];
    i.evidence[BK] = { ...ev(BK, 1), ...ev(BK, 3) };
    const r = evaluateBackupHealth(i);
    expect(r.view.backupWorkflow).toBe("LATE"); // measured from the production run 20 h ago, not from the 1 h old branch run
  });
  it("the same provenance rule governs the ciphertext verification", () => {
    const i = healthy();
    i.evidence[RH] = ev(RH, 2, { jobs: goodJobs(RH, "skipped") });
    expect(evaluateBackupHealth(i).view.backupIntegrity).toBe("NONE");
  });
  it("productionProvenance reports a reason for every rejection", () => {
    const r = productionProvenance(mkRun(1, 1, { head_branch: "x", path: `.github/workflows/${BK}` }), { policy: P, workflow: BK, onDefaultBranch: true, jobs: goodJobs(BK) });
    expect(r).toEqual({ ok: false, why: "branch x is not main" });
  });
});

describe("failure handling (uncertain = not OK)", () => {
  it("a DISABLED backup workflow fails even though it can no longer report on itself", () => {
    const i = healthy(); i.workflows[BK] = { state: "disabled_manually" };
    expect(codes(evaluateBackupHealth(i), "FAIL")).toContain("BACKUP_WORKFLOW_NOT_ACTIVE");
  });
  it("a newer failed run after an older success fails", () => {
    const i = healthy();
    i.runs[BK] = [mkRun(5, 1, { conclusion: "failure", path: `.github/workflows/${BK}` }), mkRun(1, 10, { path: `.github/workflows/${BK}` })];
    i.evidence[BK] = ev(BK, 1);
    expect(codes(evaluateBackupHealth(i), "FAIL")).toContain("BACKUP_LATEST_RUN_FAILED");
  });
  it("a run stuck in progress fails; a fresh in-progress run does not", () => {
    const i = healthy();
    i.runs[BK] = [mkRun(8, 0.5, { status: "in_progress", conclusion: null }), mkRun(1, 5, { path: `.github/workflows/${BK}` })];
    expect(evaluateBackupHealth(i).verdict).toBe("OK");
    i.runs[BK] = [mkRun(8, 4, { status: "in_progress", conclusion: null }), mkRun(1, 5, { path: `.github/workflows/${BK}` })];
    expect(codes(evaluateBackupHealth(i), "FAIL")).toContain("BACKUP_RUN_STUCK");
  });
  it("unreadable workflow or run history is a finding, never a pass", () => {
    const i = healthy(); i.workflows[BK] = { error: "HTTP 403" }; i.runs[RH] = undefined;
    expect(codes(evaluateBackupHealth(i), "FAIL")).toEqual(expect.arrayContaining(["BACKUP_WORKFLOW_UNREADABLE", "INTEGRITY_RUNS_UNREADABLE"]));
  });
});

describe("runWatchdog (GitHub REST reader, injected fetch)", () => {
  const env = { GITHUB_REPOSITORY: "o/r", GITHUB_TOKEN: "t", OPSIQ_RESTORE_ATTESTATION_AT: ATTEST };
  type Opt = { compare?: string; jobsFor?: (file: string) => unknown[]; failing?: (url: string) => boolean; branch?: string };
  function api(o: Opt = {}) {
    const seen: string[] = [];
    const fetchImpl = (async (url: string, init: { headers: Record<string, string> }) => {
      seen.push(`${url}|${Object.keys(init.headers).sort().join(",")}`);
      if (o.failing?.(url)) return { ok: false, status: 403, json: async () => ({}) };
      const wfFile = url.includes(BK) ? BK : url.includes(RH) ? RH : null;
      if (url.includes("/compare/")) return { ok: true, status: 200, json: async () => ({ status: o.compare ?? "behind" }) };
      if (url.includes("/actions/runs/") && url.includes("/jobs")) {
        const id = Number(url.match(/runs\/(\d+)\/jobs/)![1]);
        const file = id % 2 === 0 ? RH : BK;
        return { ok: true, status: 200, json: async () => ({ jobs: o.jobsFor ? o.jobsFor(file) : goodJobs(file) }) };
      }
      if (url.includes("/runs?")) {
        const r = wfFile === BK ? mkRun(1, 5, { path: `.github/workflows/${BK}`, head_branch: o.branch ?? "main" }) : mkRun(2, 240, { path: `.github/workflows/${RH}`, event: "workflow_dispatch" });
        return { ok: true, status: 200, json: async () => ({ workflow_runs: [r] }) };
      }
      return { ok: true, status: 200, json: async () => ({ state: "active" }) };
    }) as unknown as typeof fetch;
    return { fetchImpl, seen };
  }
  it("OK for a healthy production history; only the token is sent; every call targets this repository", async () => {
    const { fetchImpl, seen } = api();
    const res = await runWatchdog({ fetchImpl, env, now: NOW });
    expect(res.verdict).toBe("OK");
    expect(seen.length).toBeGreaterThan(4);
    expect(seen.every((s) => s.startsWith("https://api.github.com/repos/o/r/"))).toBe(true);
    expect(seen.every((s) => s.endsWith("accept,authorization,x-github-api-version"))).toBe(true);
  });
  it("a commit that is ahead of, diverged from, or unverifiable against main cannot count", async () => {
    for (const compare of ["ahead", "diverged"]) {
      const res = await runWatchdog({ fetchImpl: api({ compare }).fetchImpl, env, now: NOW });
      expect(res.verdict).toBe("FAIL");
      expect(res.findings.map((f: Finding) => f.code)).toContain("BACKUP_NEVER_SUCCEEDED");
    }
    const res = await runWatchdog({ fetchImpl: api({ failing: (u) => u.includes("/compare/") }).fetchImpl, env, now: NOW });
    expect(res.view.backupWorkflow).toBe("NONE");
  });
  it("a run on another branch is ignored; a jobs lookup failure means no evidence", async () => {
    expect((await runWatchdog({ fetchImpl: api({ branch: "claude/x" }).fetchImpl, env, now: NOW })).view.backupWorkflow).toBe("NONE");
    expect((await runWatchdog({ fetchImpl: api({ failing: (u) => u.includes("/jobs") }).fetchImpl, env, now: NOW })).view.backupWorkflow).toBe("NONE");
  });
  it("a 403, a network error and missing configuration all fail", async () => {
    const forbidden = await runWatchdog({ fetchImpl: api({ failing: (u) => u.includes(`/workflows/${BK}`) && !u.includes("/runs") }).fetchImpl, env, now: NOW });
    expect(forbidden.verdict).toBe("FAIL");
    expect((await runWatchdog({ fetchImpl: (async () => { throw new Error("boom"); }) as never, env, now: NOW })).verdict).toBe("FAIL");
    expect((await runWatchdog({ fetchImpl: api().fetchImpl, env: {}, now: NOW })).findings[0].code).toBe("WATCHDOG_MISCONFIGURED");
  });
  it("formatReport prints the verdict first, the three separate claims, and no credential", async () => {
    const text = formatReport(await runWatchdog({ fetchImpl: api().fetchImpl, env: { ...env, OPSIQ_RESTORE_ATTESTATION_AT: "" }, now: NOW }));
    expect(text.split("\n")[0]).toBe("BACKUP_HEALTH=WARN");
    expect(text).toMatch(/BACKUP_WORKFLOW=CURRENT[^\n]*NOT a claim about integrity or recoverability/);
    expect(text).toMatch(/BACKUP_INTEGRITY=VERIFIED[^\n]*NOT a claim about decryptability/);
    expect(text).toMatch(/RECOVERABILITY=UNVERIFIED/);
    expect(text).not.toMatch(/Bearer/);
  });
});

describe(".github/workflows/backup-watchdog.yml is read-only, credential-free and not yet scheduled", () => {
  const yml = readFileSync(resolve(process.cwd(), ".github/workflows/backup-watchdog.yml"), "utf8");
  const active = yml.split("\n").filter((l) => !l.trim().startsWith("#")).join("\n");
  it("has no schedule until separately authorised, only workflow_dispatch", () => {
    expect(active).not.toMatch(/^\s*schedule:/m);
    expect(active).toMatch(/workflow_dispatch/);
  });
  it("holds only actions:read + contents:read, no environment, no secret, no artifact upload; attestation is a variable", () => {
    expect(active).toMatch(/permissions:\n\s+actions: read\n\s+contents: read/);
    expect(active).not.toMatch(/^\s*environment:/m);
    expect(active).not.toMatch(/secrets\./);
    expect(active).not.toMatch(/upload-artifact/);
    expect(active).not.toMatch(/(R2_|AGE_|DATABASE_URL|AWS_)/);
    expect(active).toMatch(/OPSIQ_RESTORE_ATTESTATION_AT: \$\{\{ vars\.OPSIQ_RESTORE_ATTESTATION_AT \}\}/);
  });
  it("the policy's job and step names match the real production workflows (a rename cannot silently blind the monitor)", () => {
    const bk = readFileSync(resolve(process.cwd(), ".github/workflows/scheduled-backup-r2.yml"), "utf8");
    const rh = readFileSync(resolve(process.cwd(), ".github/workflows/restore-rehearsal-r2.yml"), "utf8");
    expect(bk).toContain(`name: ${P.backupJob}`);
    expect(bk).toContain(`- name: ${P.backupStep}`);
    expect(rh).toContain(`name: ${P.rehearsalJob}`);
    expect(rh).toContain(`- name: ${P.rehearsalStep}`);
    expect(P.backupWorkflow).toBe("scheduled-backup-r2.yml");
    expect(P.rehearsalWorkflow).toBe("restore-rehearsal-r2.yml");
  });
});
