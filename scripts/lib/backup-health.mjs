// Independent missed-backup / failed-rehearsal monitor (pure evaluation + a thin GitHub REST reader).
//
// WHY THIS EXISTS: a disabled or never-scheduled backup workflow produces no failure and therefore no alert -- that is
// exactly how production went without a recoverable backup unnoticed. This monitor never trusts the backup workflow to
// report on itself: it reads the workflows' ENABLED STATE and RUN HISTORY through the GitHub API. Uncertain = not OK.
//
// THREE DIFFERENT CLAIMS (never conflated; each is reported on its own line):
//   BACKUP_WORKFLOW  latest PRODUCTION backup run succeeded (the run stored and HEAD-verified an encrypted object).
//   BACKUP_INTEGRITY a PRODUCTION ciphertext-verification run (backup-recovery, no decryption) succeeded recently: an
//                    object was read back and matched its checksum and recipient stanzas. Says nothing about the newest
//                    object and nothing about decryptability.
//   RECOVERABILITY   VERIFIED only while an OWNER ATTESTATION of a witnessed decrypt+restore+erasure-reconcile exists and is
//                    recent. No workflow can establish this (age private identities are held offline and never enter
//                    GitHub), so without an attestation it is UNVERIFIED and the verdict is at best WARN.
//
// RPO vs RETRY GRACE (different things): the 24 h recovery-point age is the BREACH threshold (RPO_BREACHED, verdict FAIL).
// The retry window is EARLY WARNING placed BEFORE the breach (no successful backup for cadence minus retry window => LATE,
// verdict WARN) so a missed run can be retried before the RPO is breached. Grace never extends the breach threshold.
//
// PRODUCTION PROVENANCE: only a run of the exact production workflow file, from the default branch, triggered by schedule or
// manual dispatch, whose head commit is an ancestor of the default branch and whose real work step succeeded (not skipped)
// can count. A branch, fork, other workflow, skipped-step or cancelled run can never satisfy production backup health.
//
// It holds no database, R2, age or bucket credential; needs only the read-only workflow token (`actions: read`). It cannot
// see R2 contents (owner-run scripts/privacy/verify-r2-backup-domain.ts does). Known limit: it runs on GitHub, so a GitHub
// outage or GitHub auto-disabling scheduled workflows after 60 days without repository activity can silence it.

export const DEFAULT_POLICY = Object.freeze({
  backupWorkflow: "scheduled-backup-r2.yml",
  rehearsalWorkflow: "restore-rehearsal-r2.yml",
  defaultBranch: "main",
  backupJob: "Encrypted Backup to R2",
  backupStep: "Run encrypted backup to R2",
  rehearsalJob: "Verify stored ciphertext (no decryption)",
  rehearsalStep: "Download and verify the ciphertext",
  allowedEvents: Object.freeze(["schedule", "workflow_dispatch"]),
  /** Scheduled cadence of the backup (hours). */
  backupCadenceHours: 24,
  /** RPO BREACH threshold (engineering target, UNPROVEN): a recovery point older than this is a breach. */
  rpoBreachHours: 24,
  /** Early-warning retry window before the breach; warning fires at rpoBreachHours - retryWindowHours without a success. */
  retryWindowHours: 6,
  /** Monthly ciphertext verification + 5 days. */
  maxIntegrityAgeDays: 35,
  /** Owner-attested restore must be this recent for RECOVERABILITY=VERIFIED. */
  maxRestoreAttestationDays: 95,
  /** A run still "in progress" longer than this is treated as stuck. */
  maxRunningHours: 3,
});

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

const finding = (severity, code, workflow, detail) => ({ severity, code, workflow, detail });

/** A run counts as PRODUCTION evidence only if every provenance condition holds. Returns { ok, why }. */
export function productionProvenance(run, { policy, workflow, onDefaultBranch, jobs }) {
  if (run.path && !String(run.path).endsWith(`/${workflow}`) && run.path !== workflow) return { ok: false, why: "different workflow file" };
  if (run.head_branch !== policy.defaultBranch) return { ok: false, why: `branch ${run.head_branch} is not ${policy.defaultBranch}` };
  if (!policy.allowedEvents.includes(run.event)) return { ok: false, why: `event ${run.event} not allowed` };
  if (run.head_repository_full_name && run.repository_full_name && run.head_repository_full_name !== run.repository_full_name) return { ok: false, why: "fork run" };
  if (onDefaultBranch !== true) return { ok: false, why: "head commit is not on the default branch" };
  const job = (jobs ?? []).find((j) => j.name === (workflow === policy.backupWorkflow ? policy.backupJob : policy.rehearsalJob));
  if (!job) return { ok: false, why: "expected job missing" };
  const stepName = workflow === policy.backupWorkflow ? policy.backupStep : policy.rehearsalStep;
  const step = (job.steps ?? []).find((s) => s.name === stepName);
  if (!step || step.conclusion !== "success") return { ok: false, why: `step "${stepName}" did not succeed (${step ? step.conclusion : "missing"})` };
  return { ok: true, why: "" };
}

function ageHours(now, iso) {
  return (now - Date.parse(iso)) / HOUR;
}

/**
 * @param {{ now:number, workflows:Record<string,any>, runs:Record<string,any[]|undefined>,
 *           evidence?:Record<string, Record<string,{onDefaultBranch?:boolean, jobs?:any[]}>>,
 *           restoreAttestationAt?:string|null, policy?:any }} input
 */
export function evaluateBackupHealth(input) {
  const policy = { ...DEFAULT_POLICY, ...(input.policy ?? {}) };
  const findings = [];
  const view = { backupWorkflow: "UNKNOWN", backupIntegrity: "UNKNOWN", recoverability: "UNVERIFIED" };

  const analyse = (kind, file, label) => {
    const wf = input.workflows?.[file];
    const runs = input.runs?.[file];
    if (!wf || wf.error) { findings.push(finding("FAIL", `${kind}_WORKFLOW_UNREADABLE`, file, wf?.error ?? "workflow not returned")); return null; }
    if (wf.state !== "active") findings.push(finding("FAIL", `${kind}_WORKFLOW_NOT_ACTIVE`, file, `state=${wf.state}`));
    if (!Array.isArray(runs)) { findings.push(finding("FAIL", `${kind}_RUNS_UNREADABLE`, file, "run history not returned")); return null; }
    const sorted = [...runs].sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at));
    for (const r of sorted.filter((x) => x.status !== "completed" && ageHours(input.now, x.created_at) > policy.maxRunningHours)) {
      findings.push(finding("FAIL", `${kind}_RUN_STUCK`, file, `run ${r.id} not completed after ${Math.floor(ageHours(input.now, r.created_at))}h`));
    }
    // Only completed, successful, PRODUCTION-provenance runs count as evidence.
    const rejected = [];
    const evidenceRuns = sorted.filter((r) => {
      if (r.status !== "completed" || r.conclusion !== "success") return false;
      const ev = input.evidence?.[file]?.[String(r.id)] ?? {};
      const p = productionProvenance(r, { policy, workflow: file, onDefaultBranch: ev.onDefaultBranch, jobs: ev.jobs });
      if (!p.ok) rejected.push(`run ${r.id}: ${p.why}`);
      return p.ok;
    });
    if (rejected.length) findings.push(finding("INFO", `${kind}_NON_PRODUCTION_SUCCESS_IGNORED`, file, rejected.slice(0, 5).join("; ")));
    const latestCompleted = sorted.find((r) => r.status === "completed");
    if (latestCompleted && latestCompleted.conclusion !== "success") findings.push(finding("FAIL", `${kind}_LATEST_RUN_FAILED`, file, `latest completed run ${latestCompleted.id} concluded ${latestCompleted.conclusion}`));
    return { evidenceRuns, label };
  };

  const backup = analyse("BACKUP", policy.backupWorkflow, "backup");
  if (backup) {
    const last = backup.evidenceRuns[0];
    if (!last) {
      findings.push(finding("FAIL", "BACKUP_NEVER_SUCCEEDED", policy.backupWorkflow, "no production backup run has succeeded in the inspected history"));
      view.backupWorkflow = "NONE";
    } else {
      const age = ageHours(input.now, last.created_at);
      if (age > policy.rpoBreachHours) {
        findings.push(finding("FAIL", "RPO_BREACHED", policy.backupWorkflow, `newest production recovery point is ${age.toFixed(1)} h old; breach threshold is ${policy.rpoBreachHours} h`));
        view.backupWorkflow = "RPO_BREACHED";
      } else if (age > policy.rpoBreachHours - policy.retryWindowHours) {
        findings.push(finding("WARN", "BACKUP_LATE_RETRY_WINDOW", policy.backupWorkflow, `newest production recovery point is ${age.toFixed(1)} h old; retry window opened at ${policy.rpoBreachHours - policy.retryWindowHours} h, RPO breach at ${policy.rpoBreachHours} h`));
        view.backupWorkflow = "LATE";
      } else view.backupWorkflow = "CURRENT";
    }
  }

  const integrity = analyse("INTEGRITY", policy.rehearsalWorkflow, "ciphertext verification");
  if (integrity) {
    const last = integrity.evidenceRuns[0];
    if (!last) {
      findings.push(finding("FAIL", "INTEGRITY_NEVER_VERIFIED", policy.rehearsalWorkflow, "no production ciphertext verification has succeeded in the inspected history"));
      view.backupIntegrity = "NONE";
    } else if (ageHours(input.now, last.created_at) > policy.maxIntegrityAgeDays * 24) {
      findings.push(finding("FAIL", "INTEGRITY_STALE", policy.rehearsalWorkflow, `last production ciphertext verification ${last.created_at} is older than ${policy.maxIntegrityAgeDays} days`));
      view.backupIntegrity = "STALE";
    } else view.backupIntegrity = "VERIFIED";
  }

  const att = input.restoreAttestationAt ? Date.parse(input.restoreAttestationAt) : NaN;
  if (Number.isFinite(att) && att <= input.now && input.now - att <= policy.maxRestoreAttestationDays * DAY) view.recoverability = "VERIFIED";
  else {
    view.recoverability = Number.isFinite(att) && att <= input.now ? "STALE" : "UNVERIFIED";
    findings.push(finding("WARN", "RECOVERABILITY_UNVERIFIED", "-", "no recent owner-attested witnessed decrypt+restore+erasure-reconcile; a workflow success or ciphertext verification does not establish recoverability"));
  }

  const verdict = findings.some((f) => f.severity === "FAIL") ? "FAIL" : findings.some((f) => f.severity === "WARN") ? "WARN" : "OK";
  return { verdict, view, findings };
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

/** Reads workflow state, recent runs, and for candidate successes the jobs and default-branch ancestry; then evaluates. Never throws. */
export async function runWatchdog({ fetchImpl = fetch, env = process.env, now = Date.now(), policy } = {}) {
  const repo = env.GITHUB_REPOSITORY;
  const token = env.GITHUB_TOKEN;
  if (!repo || !token) return { verdict: "FAIL", view: { backupWorkflow: "UNKNOWN", backupIntegrity: "UNKNOWN", recoverability: "UNVERIFIED" }, findings: [finding("FAIL", "WATCHDOG_MISCONFIGURED", "-", "GITHUB_REPOSITORY and GITHUB_TOKEN are required")] };
  const p = { ...DEFAULT_POLICY, ...(policy ?? {}) };
  const workflows = {};
  const runs = {};
  const evidence = {};
  for (const file of [p.backupWorkflow, p.rehearsalWorkflow]) {
    const base = `https://api.github.com/repos/${repo}/actions/workflows/${file}`;
    const wf = await getJson(fetchImpl, base, token);
    workflows[file] = wf.error ? { error: wf.error } : { state: wf.body.state };
    const r = await getJson(fetchImpl, `${base}/runs?per_page=30&exclude_pull_requests=true`, token);
    if (r.error || !Array.isArray(r.body?.workflow_runs)) { runs[file] = undefined; continue; }
    runs[file] = r.body.workflow_runs.map((x) => ({ id: x.id, status: x.status, conclusion: x.conclusion, created_at: x.created_at, event: x.event, head_branch: x.head_branch, head_sha: x.head_sha, path: x.path, head_repository_full_name: x.head_repository?.full_name, repository_full_name: x.repository?.full_name }));
    evidence[file] = {};
    // Fetch provenance only for the newest few successful candidates (bounded API use).
    const candidates = runs[file].filter((x) => x.status === "completed" && x.conclusion === "success").sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at)).slice(0, 5);
    for (const c of candidates) {
      const cmp = await getJson(fetchImpl, `https://api.github.com/repos/${repo}/compare/${p.defaultBranch}...${c.head_sha}`, token);
      const jobs = await getJson(fetchImpl, `https://api.github.com/repos/${repo}/actions/runs/${c.id}/jobs?per_page=30`, token);
      evidence[file][String(c.id)] = {
        onDefaultBranch: !cmp.error && (cmp.body?.status === "identical" || cmp.body?.status === "behind"),
        jobs: jobs.error ? [] : (jobs.body?.jobs ?? []).map((j) => ({ name: j.name, conclusion: j.conclusion, steps: (j.steps ?? []).map((s) => ({ name: s.name, conclusion: s.conclusion })) })),
      };
    }
  }
  return evaluateBackupHealth({ now, workflows, runs, evidence, restoreAttestationAt: env.OPSIQ_RESTORE_ATTESTATION_AT || null, policy: p });
}

export function formatReport(result) {
  const v = result.view ?? {};
  const lines = [
    `BACKUP_HEALTH=${result.verdict}`,
    `BACKUP_WORKFLOW=${v.backupWorkflow} (latest production backup run; NOT a claim about integrity or recoverability)`,
    `BACKUP_INTEGRITY=${v.backupIntegrity} (ciphertext verification; NOT a claim about decryptability)`,
    `RECOVERABILITY=${v.recoverability} (owner-attested witnessed restore only)`,
  ];
  for (const f of result.findings) lines.push(`${f.severity} ${f.code} workflow=${f.workflow} ${f.detail}`);
  return lines.join("\n");
}
