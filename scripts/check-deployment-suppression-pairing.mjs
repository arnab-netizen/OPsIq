#!/usr/bin/env node
/**
 * Pre-push guard: a vercel.json git.deploymentEnabled change must travel with its regression-test update, and that
 * test must pass locally before the push. See scripts/lib/deployment-suppression-pairing.mjs for the rules.
 *
 * Usage: node scripts/check-deployment-suppression-pairing.mjs [baseRef=origin/main] [--no-run] [--pre-push]
 * --pre-push (used by .githooks/pre-push; reads git's "<local ref> <local sha> <remote ref> <remote sha>" lines on stdin) evaluates the
 * COMMIT BEING PUSHED, not the working tree, and requires that commit to carry a false suppression entry for its own branch. A pushed ref whose
 * suppression map differs from the base is executable-validated only when it is the checked-out HEAD; any other such ref fails closed.
 * Local test run needs a loopback TEST_DATABASE_URL (the test-database guard refuses anything else); without one the check fails
 * closed unless OPSIQ_PREPUSH_STATIC_ONLY=1. --no-run performs only the static pairing check. Exit 0 = ok or unchanged; 1 = violation or test failure.
 */
import { execFileSync, spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { evaluatePairing, evaluatePushedBranchSuppression, deploymentRulesChanged, FREEZE_TEST_PATH, ZERO_SHA } from "./lib/deployment-suppression-pairing.mjs";

const args = process.argv.slice(2);
const noRun = args.includes("--no-run");
const baseRef = args.find((a) => !a.startsWith("--")) || "origin/main";
const git = (...a) => execFileSync("git", a, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });

if (args.includes("--pre-push")) {
  const base = args.find((a) => !a.startsWith("--")) || "origin/main";
  const problems = [];
  const pushed = readFileSync(0, "utf8").split("\n").map((l) => l.trim().split(/\s+/)).filter((f) => f.length >= 4);
  let head = "";
  try { head = git("rev-parse", "HEAD").trim(); } catch { head = ""; }
  let baseConfigPP = {};
  try { baseConfigPP = JSON.parse(git("show", `${base}:vercel.json`)); } catch { problems.push(`cannot read vercel.json at ${base}; treating as a violation (fail closed).`); }
  for (const [, sha, remoteRef] of pushed) {
    if (ZERO_SHA.test(sha) || !remoteRef.startsWith("refs/heads/")) continue;
    const branch = remoteRef.slice("refs/heads/".length);
    let headConfig; let testSource;
    try { headConfig = JSON.parse(git("show", `${sha}:vercel.json`)); testSource = git("show", `${sha}:${FREEZE_TEST_PATH}`); }
    catch { problems.push(`${branch}: cannot read vercel.json or the freeze test from the commit being pushed (${sha.slice(0, 9)}); fail closed.`); continue; }
    problems.push(...evaluatePushedBranchSuppression({ branch, headConfig }).problems.map((p) => `${branch}: ${p}`));
    let changedFiles = [];
    try { changedFiles = git("diff", "--name-only", `${base}...${sha}`).split("\n").filter(Boolean); } catch { changedFiles = []; }
    problems.push(...evaluatePairing({ baseConfig: baseConfigPP, headConfig, changedFiles, testSource }).problems.map((p) => `${branch}: ${p}`));
    // The executable freeze-test stage below runs against the CHECKED-OUT tree. When this ref's suppression map differs from the
    // base, that stage must therefore run on exactly this commit; any other ref (non-HEAD, or a second ref in a multi-ref push)
    // cannot be validated here, so it fails closed with instructions instead of passing on static evidence alone.
    if (sha !== head && deploymentRulesChanged(baseConfigPP, headConfig)) {
      problems.push(`${branch}: its git.deploymentEnabled map differs from ${base}, so the freeze test must pass on exactly the commit being pushed (${sha.slice(0, 9)}), which is not the checked-out HEAD${head ? ` (${head.slice(0, 9)})` : ""}. Check out ${branch} (clean working tree), then push that one governed branch on its own.`);
    }
    if (sha === head) {
      let drift = "";
      try { drift = git("diff", "--name-only", sha, "--", "vercel.json", FREEZE_TEST_PATH).trim(); } catch { drift = "unknown"; }
      if (drift) problems.push(`${branch}: the working tree differs from the commit being pushed in: ${drift.split("\n").join(", ")}. Local tests ran on the working tree, not on what will be published; commit or discard the difference first.`);
    }
  }
  if (problems.length) {
    console.error("deployment-suppression-pairing (pre-push): FAIL");
    for (const p of problems) console.error("  - " + p);
    process.exit(1);
  }
  console.log("deployment-suppression-pairing (pre-push): every pushed branch carries its own false suppression entry in the pushed commit.");
  // fall through to the pairing/freeze-test run below only when nothing was pushed to evaluate
  if (pushed.length) { if (noRun) process.exit(0); }
}

let baseConfig = {};
try { baseConfig = JSON.parse(git("show", `${baseRef}:vercel.json`)); } catch { console.error(`deployment-suppression-pairing: cannot read vercel.json at ${baseRef}; treating base as empty`); }
const headConfig = JSON.parse(readFileSync("vercel.json", "utf8"));
let changedFiles = [];
try { changedFiles = git("diff", "--name-only", `${baseRef}...HEAD`).split("\n").filter(Boolean); } catch { changedFiles = []; }
try { changedFiles.push(...git("diff", "--name-only", "HEAD").split("\n").filter(Boolean)); } catch { /* none */ }

const result = evaluatePairing({ baseConfig, headConfig, changedFiles, testSource: readFileSync(FREEZE_TEST_PATH, "utf8") });
if (!result.changed) { console.log("deployment-suppression-pairing: git.deploymentEnabled unchanged vs " + baseRef + " - nothing to check."); process.exit(0); }
if (!result.ok) {
  console.error("deployment-suppression-pairing: FAIL");
  for (const p of result.problems) console.error("  - " + p);
  process.exit(1);
}
console.log("deployment-suppression-pairing: static pairing OK (test updated, exact-key list and per-key assertions match, all false).");
if (noRun) process.exit(0);
const dbUrl = process.env.TEST_DATABASE_URL || "";
let loopback = false;
try { const h = new URL(dbUrl).hostname; loopback = h === "127.0.0.1" || h === "localhost" || h === "::1" || h === "[::1]"; } catch { loopback = false; }
if (!loopback) {
  if (process.env.OPSIQ_PREPUSH_STATIC_ONLY === "1") { console.warn("deployment-suppression-pairing: OPSIQ_PREPUSH_STATIC_ONLY=1 - freeze test NOT executed locally (explicit opt-in); CI will run it."); process.exit(0); }
  console.error("deployment-suppression-pairing: the freeze test must pass locally before this push, but TEST_DATABASE_URL is not a loopback database (the repository test-database guard refuses anything else).");
  console.error("  Set DATABASE_URL and TEST_DATABASE_URL to a disposable loopback database and OPSIQ_DB_TARGET=ci, then push again; or set OPSIQ_PREPUSH_STATIC_ONLY=1 to accept a static-only check.");
  process.exit(1);
}
const run = spawnSync("npx", ["vitest", "run", FREEZE_TEST_PATH], { stdio: "inherit", env: process.env });
if (run.status !== 0) { console.error("deployment-suppression-pairing: the freeze test did not pass locally; fix before pushing."); process.exit(1); }
console.log("deployment-suppression-pairing: freeze test passed locally.");
