/**
 * RELEASE_HOLD guard for automatic Git production deployment.
 *
 * `git.deploymentEnabled.main = false` stops Vercel's Git integration from creating a deployment for any
 * commit pushed to main (the evaluated vercel.json is the incoming commit's own, so the commit that
 * introduces the rule is not deployed either; verified on non-production branches on 2026-11-25).
 * Preview deployments for other branches are unaffected because unspecified branches default to enabled.
 *
 * To lift the hold deliberately, remove the `git` block in a reviewed change; that commit's own
 * vercel.json then enables deployment again. This test exists so the rule cannot be weakened by accident
 * (for example by a wildcard `true` rule, which Vercel resolves in favour of deploying).
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const config = JSON.parse(readFileSync(join(process.cwd(), "vercel.json"), "utf8"));

describe("vercel.json release-hold freeze", () => {
  it("disables automatic Git deployment of main", () => {
    expect(config.git?.deploymentEnabled?.main).toBe(false);
  });

  it("suppresses automatic Git deployment of the PR-A verification branch, the isolated Main Integration repair branches and the Route A reconciliation branch only (no Preview build while Preview database isolation is unverified)", () => {
    const rules = config.git?.deploymentEnabled ?? {};
    expect(rules["claude/r6-pr-a-schema-release"]).toBe(false);
    expect(rules["claude/main-integration-repair"]).toBe(false);
    expect(rules["claude/main-integration-repair-2"]).toBe(false);
    expect(rules["claude/route-a-reconciliation"]).toBe(false);
    expect(rules.main).toBe(false);
    expect(rules["claude/r6-integration-candidate"]).toBe(false);
    expect(rules["claude/r6-financial-successor"]).toBe(false);
    expect(rules["claude/r6-gate2-package"]).toBe(false);
    expect(rules["claude/a06-business-context"]).toBe(false);
    expect(rules["claude/stage7-mfa-probes"]).toBe(false);
    expect(rules["claude/finance-assignment-source"]).toBe(false);
    expect(rules["claude/integration-finance-a06"]).toBe(false);
    expect(rules["claude/post-753-small-batch"]).toBe(false);
    expect(rules["claude/period-final-day-provisional"]).toBe(false);
    expect(rules["claude/next-security-16-5-3"]).toBe(false);
    expect(rules["claude/recovery-remediation-prep"]).toBe(false);
    expect(rules["claude/main-gate-month-end-clock-pin"]).toBe(false);
    expect(rules["claude/learning-blocked-admission-fault-evidence"]).toBe(false);
    expect(rules["claude/learning-final-rejection-lifecycle"]).toBe(false);
    expect(rules["claude/learning-create-route-server-authority"]).toBe(false);
    expect(rules["claude/billing-replay-test-clock-pin"]).toBe(false);
    expect(rules["claude/learning-classification-consistency"]).toBe(false);
    expect(rules["claude/learning-audit-atomicity"]).toBe(false);
    expect(rules["claude/learning-authoritative-outcome"]).toBe(false);
    expect(rules["claude/learning-provenance-outcome-time"]).toBe(false);
    expect(rules["claude/learning-admission-stale-eligibility-v2"]).toBe(false);
    expect(rules["claude/ai-validator-canonicalization"]).toBe(false);
    expect(rules["claude/prepush-non-head-push-guard"]).toBe(false);
    expect(rules["claude/prepush-branch-suppression-guard"]).toBe(false);
    expect(rules["claude/a08-learning-evidence"]).toBe(false);
    expect(rules["claude/ci-db-verification-timeout-55"]).toBe(false);
    expect(rules["claude/business-scope-stale-continuations"]).toBe(false);
    expect(Object.keys(rules).sort()).toEqual(["claude/a06-business-context", "claude/a08-learning-evidence", "claude/ai-validator-canonicalization", "claude/billing-replay-test-clock-pin", "claude/business-scope-stale-continuations", "claude/ci-db-verification-timeout-55", "claude/finance-assignment-source", "claude/integration-finance-a06", "claude/learning-admission-stale-eligibility-v2", "claude/learning-audit-atomicity", "claude/learning-authoritative-outcome", "claude/learning-blocked-admission-fault-evidence", "claude/learning-classification-consistency", "claude/learning-create-route-server-authority", "claude/learning-final-rejection-lifecycle", "claude/learning-provenance-outcome-time", "claude/main-gate-month-end-clock-pin", "claude/main-integration-repair", "claude/main-integration-repair-2", "claude/next-security-16-5-3", "claude/period-final-day-provisional", "claude/post-753-small-batch", "claude/prepush-branch-suppression-guard", "claude/prepush-non-head-push-guard", "claude/r6-financial-successor", "claude/r6-gate2-package", "claude/r6-integration-candidate", "claude/r6-pr-a-schema-release", "claude/recovery-remediation-prep", "claude/route-a-reconciliation", "claude/stage7-mfa-probes", "main"]);
  });

  it("has no rule that could re-enable main through a wildcard or pattern", () => {
    const rules = config.git?.deploymentEnabled ?? {};
    expect(typeof rules).toBe("object");
    for (const [pattern, enabled] of Object.entries(rules)) {
      if (enabled === true) {
        expect(pattern === "main" || /[*?[\]{}!]/.test(pattern)).toBe(false);
      }
    }
  });

  it("keeps the ignored-build step and the scheduler cron unchanged", () => {
    expect(config.ignoreCommand).toBe("node scripts/vercel-ignore-build.mjs");
    expect(config.crons).toEqual([{ path: "/api/internal/cron/scheduler", schedule: "0 3 * * *" }]);
  });
});
