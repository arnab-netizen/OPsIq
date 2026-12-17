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
    expect(rules["claude/opsiq-website-acquisition-hiy8vb"]).toBe(false);
    expect(Object.keys(rules).sort()).toEqual(["claude/main-integration-repair", "claude/main-integration-repair-2", "claude/opsiq-website-acquisition-hiy8vb", "claude/r6-integration-candidate", "claude/r6-pr-a-schema-release", "claude/route-a-reconciliation", "main"]);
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
    // The shared script stays the final arbiter; the candidate guard can only add a skip for one exact branch.
    expect(config.ignoreCommand).toBe("node scripts/vercel-ignore-candidate-guard.mjs || node scripts/vercel-ignore-build.mjs");
    expect(config.crons).toEqual([{ path: "/api/internal/cron/scheduler", schedule: "0 3 * * *" }]);
  });
});
