// Independent missed-backup / failed-rehearsal monitor (pure evaluation + a thin GitHub REST reader).
//
// WHY THIS EXISTS: a disabled or never-scheduled backup workflow produces no failure and therefore no alert -- that is
// exactly how production went without a recoverable backup for two months. This monitor never trusts the backup
// workflow to report on itself: it reads the workflows' ENABLED STATE and RUN HISTORY through the GitHub API and fails
// when a backup or a rehearsal is missing, stale, failed, stuck or unreadable. Uncertain = FAIL.
//
// It holds no database, R2, age or bucket credential and needs only the built-in read-only workflow token
// (`actions: read`). It cannot see R2 directly; verifying object contents remains the owner-run
// scripts/privacy/verify-r2-backup-domain.ts (separate read-only R2 credential -- a credential change that needs its own
// authorisation). Known limit: it runs on GitHub, so a GitHub-wide outage or GitHub auto-disabling scheduled workflows after
// 60 days without repository activity can silence it; the owner-run monthly verifier and the Neon console are the
// independent second signals.

export const DEFAULT_POLICY = Object.freeze({
  backupWorkflow: "scheduled-backup-r2.yml",
  rehearsalWorkflow: "restore-rehearsal-r2.yml",
  /** RPO 24 h (engineering target, UNPROVEN) + 6 h grace for runner queueing and one retry. */
  maxBackupAgeHours: 30,
  /** Monthly rehearsal + 5 days grace. */
  maxRehearsalAgeDays: 35,
  /** A run still "in progress" longer than this is treated as stuck. */
  maxRunningHours: 3,
});

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

function finding(code, workflow, detail) {
  return { code, workflow, detail };
}

function evaluateOne({ kind, workflow, wf, runs, now, maxAgeMs, maxRunningMs, label }) {
  const out = [];
  if (!wf || wf.error) {
    out.push(finding(`${kind}_WORKFLOW_UNREADABLE`, workflow, wf?.error ?? "workflow not returned"));
    return out;
  }
  if (wf.state !== "active") out.push(finding(`${kind}_WORKFLOW_NOT_ACTIVE`, workflow, `state=${wf.state}`));
  if (!Array.isArray(runs)) {
    out.push(finding(`${kind}_RUNS_UNREADABLE`, workflow, "run history not returned"));
    return out;
  }
  const sorted = [...runs].sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at));
  const completed = sorted.filter((r) => r.status === "completed");
  const stuck = sorted.filter((r) => r.status !== "completed" && now - Date.parse(r.created_at) > maxRunningMs);
  for (const r of stuck) out.push(finding(`${kind}_RUN_STUCK`, workflow, `run ${r.id} not completed after ${Math.floor((now - Date.parse(r.created_at)) / HOUR)}h`));
  const lastSuccess = completed.find((r) => r.conclusion === "success");
  if (!lastSuccess) {
    out.push(finding(`${kind}_NEVER_SUCCEEDED`, workflow, `no successful ${label} run in the inspected history (${sorted.length} runs)`));
  } else if (now - Date.parse(lastSuccess.created_at) > maxAgeMs) {
    out.push(finding(`${kind}_STALE`, workflow, `last success ${lastSuccess.created_at} is older than the allowed age`));
  }
  const latest = completed[0];
  if (latest && latest.conclusion !== "success") out.push(finding(`${kind}_LATEST_RUN_FAILED`, workflow, `latest completed run ${latest.id} concluded ${latest.conclusion}`));
  return out;
}

/**
 * @param {{ now: number, workflows: Record<string, any>, runs: Record<string, any[]|undefined>, policy?: Partial<typeof DEFAULT_POLICY> }} input
 * @returns {{ verdict: "OK"|"FAIL", findings: {code:string, workflow:string, detail:string}[] }}
 */
export function evaluateBackupHealth(input) {
  const policy = { ...DEFAULT_POLICY, ...(input.policy ?? {}) };
  const findings = [
    ...evaluateOne({ kind: "BACKUP", workflow: policy.backupWorkflow, wf: input.workflows?.[policy.backupWorkflow], runs: input.runs?.[policy.backupWorkflow], now: input.now, maxAgeMs: policy.maxBackupAgeHours * HOUR, maxRunningMs: policy.maxRunningHours * HOUR, label: "backup" }),
    ...evaluateOne({ kind: "REHEARSAL", workflow: policy.rehearsalWorkflow, wf: input.workflows?.[policy.rehearsalWorkflow], runs: input.runs?.[policy.rehearsalWorkflow], now: input.now, maxAgeMs: policy.maxRehearsalAgeDays * DAY, maxRunningMs: policy.maxRunningHours * HOUR, label: "rehearsal" }),
  ];
  return { verdict: findings.length === 0 ? "OK" : "FAIL", findings };
}

async function getJson(fetchImpl, url, token) {
  try {
    const res = await fetchImpl(url, { headers: { accept: "application/vnd.github+json", authorization: `Bearer ${token}`, "x-github-api-version": "2022-11-28" } });
    if (!res.ok) return { error: `HTTP ${res.status}` };
    return { body: await res.json() };
  } catch {
    return { error: "request failed" };
  }
}

/** Reads workflow state + recent runs for both workflows, then evaluates. Never throws; any read failure becomes a finding. */
export async function runWatchdog({ fetchImpl = fetch, env = process.env, now = Date.now(), policy } = {}) {
  const repo = env.GITHUB_REPOSITORY;
  const token = env.GITHUB_TOKEN;
  if (!repo || !token) return { verdict: "FAIL", findings: [finding("WATCHDOG_MISCONFIGURED", "-", "GITHUB_REPOSITORY and GITHUB_TOKEN are required")] };
  const p = { ...DEFAULT_POLICY, ...(policy ?? {}) };
  const workflows = {};
  const runs = {};
  for (const file of [p.backupWorkflow, p.rehearsalWorkflow]) {
    const base = `https://api.github.com/repos/${repo}/actions/workflows/${file}`;
    const wf = await getJson(fetchImpl, base, token);
    workflows[file] = wf.error ? { error: wf.error } : { state: wf.body.state };
    const r = await getJson(fetchImpl, `${base}/runs?per_page=30&exclude_pull_requests=true`, token);
    runs[file] = r.error || !Array.isArray(r.body?.workflow_runs) ? undefined : r.body.workflow_runs.map((x) => ({ id: x.id, status: x.status, conclusion: x.conclusion, created_at: x.created_at }));
  }
  return evaluateBackupHealth({ now, workflows, runs, policy: p });
}

export function formatReport(result) {
  const lines = [`BACKUP_HEALTH=${result.verdict}`];
  for (const f of result.findings) lines.push(`${f.code} workflow=${f.workflow} ${f.detail}`);
  return lines.join("\n");
}
