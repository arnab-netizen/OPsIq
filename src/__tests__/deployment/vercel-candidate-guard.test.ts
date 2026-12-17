/**
 * Branch-specific secondary suppression for the website candidate branch.
 * Spawns the real script (no mocks) with controlled VERCEL_GIT_COMMIT_REF values,
 * and also evaluates the composed `ignoreCommand` from vercel.json through a shell.
 * No network, no Vercel API, no push.
 */
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const BRANCH = "claude/opsiq-website-acquisition-hiy8vb";
const guard = join(process.cwd(), "scripts", "vercel-ignore-candidate-guard.mjs");
const config = JSON.parse(readFileSync(join(process.cwd(), "vercel.json"), "utf8"));

function runGuard(ref: string | undefined): number | null {
  const env: NodeJS.ProcessEnv = { PATH: process.env.PATH };
  if (ref !== undefined) env.VERCEL_GIT_COMMIT_REF = ref;
  return spawnSync(process.execPath, [guard], { env, encoding: "utf8" }).status;
}

describe("vercel candidate guard (branch-specific secondary suppression)", () => {
  it("skips (exit 0) only the exact candidate branch", () => {
    expect(runGuard(BRANCH)).toBe(0);
  });

  it.each([
    ["main", "main"],
    ["another claude branch", "claude/website-beta-copy-correction"],
    ["a release branch", "release/firsttry-3-0-0-page-status-2"],
    ["prefix of the candidate", "claude/opsiq-website-acquisition"],
    ["candidate plus suffix", `${BRANCH}-2`],
    ["candidate as a path prefix", `${BRANCH}/x`],
    ["different case", BRANCH.toUpperCase()],
    ["leading space", ` ${BRANCH}`],
    ["trailing space", `${BRANCH} `],
    ["trailing newline", `${BRANCH}\n`],
    ["refs/heads form", `refs/heads/${BRANCH}`],
    ["empty string", ""],
    ["whitespace only", "   "],
    ["glob character", "claude/*"],
    ["regex-ish", "claude/opsiq-website-acquisition-hiy8v."],
  ])("defers (exit 1) for %s", (_label, ref) => {
    expect(runGuard(ref)).toBe(1);
  });

  it("defers (exit 1) when the ref variable is missing", () => {
    expect(runGuard(undefined)).toBe(1);
  });

  it("composed ignoreCommand: candidate is skipped without consulting the shared script", () => {
    const r = spawnSync("sh", ["-c", config.ignoreCommand], {
      cwd: process.cwd(),
      env: { PATH: process.env.PATH, VERCEL_GIT_COMMIT_REF: BRANCH },
      encoding: "utf8",
    });
    expect(r.status).toBe(0);
    expect(`${r.stdout}${r.stderr}`).not.toMatch(/CONTINUE_DEPLOYMENT|SKIP_DEPLOYMENT/);
  });

  it("composed ignoreCommand: other branches get exactly the shared script's verdict and output", () => {
    const env = { PATH: process.env.PATH, VERCEL_GIT_COMMIT_REF: "main" };
    const composed = spawnSync("sh", ["-c", config.ignoreCommand], { cwd: process.cwd(), env, encoding: "utf8" });
    const sharedAlone = spawnSync(process.execPath, ["scripts/vercel-ignore-build.mjs"], { cwd: process.cwd(), env, encoding: "utf8" });
    expect(composed.status).toBe(sharedAlone.status);
    expect(`${composed.stdout}${composed.stderr}`).toBe(`${sharedAlone.stdout}${sharedAlone.stderr}`);
    expect(`${composed.stdout}${composed.stderr}`).toMatch(/Decision: (SKIP|CONTINUE)_DEPLOYMENT/);
  });

  it("does not modify the shared ignore script contract and keeps the primary control", () => {
    const shared = readFileSync(join(process.cwd(), "scripts", "vercel-ignore-build.mjs"), "utf8");
    expect(shared).not.toContain(BRANCH);
    expect(config.git.deploymentEnabled[BRANCH]).toBe(false);
    expect(config.git.deploymentEnabled.main).toBe(false);
  });
});
