import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
// @ts-expect-error -- plain ESM script module (no declaration file); shape is asserted by the tests below
import { evaluateBackupHealth, runWatchdog, formatReport, DEFAULT_POLICY } from "../../../scripts/lib/backup-health.mjs";

const NOW = Date.parse("2027-01-10T12:00:00Z");
const H = 3_600_000;
const BK = DEFAULT_POLICY.backupWorkflow as string;
const RH = DEFAULT_POLICY.rehearsalWorkflow as string;
const run = (id: number, hoursAgo: number, conclusion: string | null = "success", status = "completed") => ({ id, status, conclusion, created_at: new Date(NOW - hoursAgo * H).toISOString() });
const healthy = () => ({
  now: NOW,
  workflows: { [BK]: { state: "active" }, [RH]: { state: "active" } },
  runs: { [BK]: [run(1, 5)], [RH]: [run(2, 24 * 10)] },
});
const codes = (r: { findings: { code: string }[] }) => r.findings.map((f) => f.code).sort();

describe("evaluateBackupHealth (pure; uncertain = FAIL)", () => {
  it("OK only when both workflows are active, recently successful and not failing", () => {
    expect(evaluateBackupHealth(healthy())).toEqual({ verdict: "OK", findings: [] });
  });
  it("a DISABLED backup workflow fails even though it can no longer report on itself (the 2026 failure mode)", () => {
    const i = healthy();
    i.workflows[BK] = { state: "disabled_manually" };
    expect(codes(evaluateBackupHealth(i))).toContain("BACKUP_WORKFLOW_NOT_ACTIVE");
  });
  it("a backup that never succeeded fails (today's truth for the R2 path)", () => {
    const i = healthy();
    i.runs[BK] = [run(3, 2, "failure")];
    expect(codes(evaluateBackupHealth(i))).toEqual(["BACKUP_LATEST_RUN_FAILED", "BACKUP_NEVER_SUCCEEDED"]);
    i.runs[BK] = [];
    expect(codes(evaluateBackupHealth(i))).toEqual(["BACKUP_NEVER_SUCCEEDED"]);
  });
  it("staleness boundary: exactly at the allowed age passes, one minute over fails (24 h RPO + 6 h grace)", () => {
    const i = healthy();
    i.runs[BK] = [run(4, 30)];
    expect(evaluateBackupHealth(i).verdict).toBe("OK");
    i.runs[BK] = [{ ...run(4, 30), created_at: new Date(NOW - 30 * H - 60_000).toISOString() }];
    expect(codes(evaluateBackupHealth(i))).toEqual(["BACKUP_STALE"]);
  });
  it("a newer failed run after an older success fails even though a recent success exists", () => {
    const i = healthy();
    i.runs[BK] = [run(6, 1, "failure"), run(5, 20, "success")];
    expect(codes(evaluateBackupHealth(i))).toEqual(["BACKUP_LATEST_RUN_FAILED"]);
  });
  it("a run stuck in progress fails; a fresh in-progress run does not", () => {
    const i = healthy();
    i.runs[BK] = [run(8, 0.5, null, "in_progress"), run(7, 5)];
    expect(evaluateBackupHealth(i).verdict).toBe("OK");
    i.runs[BK] = [run(8, 4, null, "in_progress"), run(7, 5)];
    expect(codes(evaluateBackupHealth(i))).toEqual(["BACKUP_RUN_STUCK"]);
  });
  it("rehearsal: monthly cadence with 5 days grace; failed or missing rehearsal fails", () => {
    const i = healthy();
    i.runs[RH] = [run(9, 24 * 36)];
    expect(codes(evaluateBackupHealth(i))).toEqual(["REHEARSAL_STALE"]);
    i.runs[RH] = [run(9, 24 * 2, "failure"), run(10, 24 * 20)];
    expect(codes(evaluateBackupHealth(i))).toEqual(["REHEARSAL_LATEST_RUN_FAILED"]);
    i.runs[RH] = [];
    expect(codes(evaluateBackupHealth(i))).toEqual(["REHEARSAL_NEVER_SUCCEEDED"]);
  });
  it("unreadable workflow or run history is a finding, never a pass", () => {
    const i = healthy();
    i.workflows[BK] = { error: "HTTP 403" } as never;
    i.runs[RH] = undefined as never;
    expect(codes(evaluateBackupHealth(i))).toEqual(["BACKUP_WORKFLOW_UNREADABLE", "REHEARSAL_RUNS_UNREADABLE"]);
  });
});

describe("runWatchdog (GitHub REST reader, injected fetch)", () => {
  const env = { GITHUB_REPOSITORY: "o/r", GITHUB_TOKEN: "t" };
  const api = (states: Record<string, string>, runsByFile: Record<string, unknown[]>, failing = new Set<string>()) =>
    (async (url: string) => {
      const file = Object.keys(states).find((f) => url.includes(`/workflows/${f}`))!;
      if (failing.has(url) || failing.has(file)) return { ok: false, status: 403, json: async () => ({}) };
      return url.includes("/runs") ? { ok: true, status: 200, json: async () => ({ workflow_runs: runsByFile[file] }) } : { ok: true, status: 200, json: async () => ({ state: states[file] }) };
    }) as unknown as typeof fetch;
  const wr = (id: number, hoursAgo: number, conclusion = "success") => ({ id, status: "completed", conclusion, created_at: new Date(NOW - hoursAgo * H).toISOString() });

  it("reports OK for a healthy history and sends only the token (no other secret) to the GitHub API", async () => {
    const seen: string[] = [];
    const base = api({ [BK]: "active", [RH]: "active" }, { [BK]: [wr(1, 3)], [RH]: [wr(2, 100)] });
    const res = await runWatchdog({ fetchImpl: (async (u: string, o: { headers: Record<string, string> }) => { seen.push(`${u}|${Object.keys(o.headers).sort().join(",")}`); return (base as unknown as (u: string, o: unknown) => Promise<unknown>)(u, o); }) as never, env, now: NOW });
    expect(res.verdict).toBe("OK");
    expect(seen.every((s) => s.startsWith("https://api.github.com/repos/o/r/actions/workflows/"))).toBe(true);
    expect(seen.every((s) => s.endsWith("accept,authorization,x-github-api-version"))).toBe(true);
  });
  it("a 403 from the API, a network error and missing configuration all FAIL (uncertain = block)", async () => {
    const forbidden = await runWatchdog({ fetchImpl: api({ [BK]: "active", [RH]: "active" }, {}, new Set([BK])), env, now: NOW });
    expect(forbidden.verdict).toBe("FAIL");
    expect(forbidden.findings.map((f: { code: string }) => f.code)).toContain("BACKUP_WORKFLOW_UNREADABLE");
    const down = await runWatchdog({ fetchImpl: (async () => { throw new Error("boom"); }) as never, env, now: NOW });
    expect(down.verdict).toBe("FAIL");
    expect((await runWatchdog({ fetchImpl: api({}, {}), env: {}, now: NOW })).findings[0].code).toBe("WATCHDOG_MISCONFIGURED");
  });
  it("formatReport prints the verdict line first and no credential", async () => {
    const res = await runWatchdog({ fetchImpl: api({ [BK]: "disabled_manually", [RH]: "active" }, { [BK]: [], [RH]: [wr(2, 5)] }), env, now: NOW });
    const text = formatReport(res);
    expect(text.split("\n")[0]).toBe("BACKUP_HEALTH=FAIL");
    expect(text).toMatch(/BACKUP_WORKFLOW_NOT_ACTIVE/);
    expect(text).not.toMatch(/Bearer|token/i);
  });
});

describe(".github/workflows/backup-watchdog.yml is read-only, credential-free and not yet scheduled", () => {
  const yml = readFileSync(resolve(process.cwd(), ".github/workflows/backup-watchdog.yml"), "utf8");
  const active = yml.split("\n").filter((l) => !l.trim().startsWith("#")).join("\n");
  it("has no schedule until separately authorised, only workflow_dispatch", () => {
    expect(active).not.toMatch(/^\s*schedule:/m);
    expect(active).toMatch(/workflow_dispatch/);
  });
  it("holds only actions:read + contents:read, no environment, no repository secret, no artifact upload", () => {
    expect(active).toMatch(/permissions:\n\s+actions: read\n\s+contents: read/);
    expect(active).not.toMatch(/^\s*environment:/m);
    expect(active).not.toMatch(/secrets\./);
    expect(active).not.toMatch(/upload-artifact/);
    expect(active).not.toMatch(/(R2_|AGE_|DATABASE_URL|AWS_)/);
  });
});
