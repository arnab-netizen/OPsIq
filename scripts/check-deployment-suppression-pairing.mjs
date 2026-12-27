#!/usr/bin/env node
/**
 * Pre-push guard: a vercel.json git.deploymentEnabled change must travel with its regression-test update, and that
 * test must pass locally before the push. See scripts/lib/deployment-suppression-pairing.mjs for the rules.
 *
 * Usage: node scripts/check-deployment-suppression-pairing.mjs [baseRef=origin/main] [--no-run]
 * Local test run needs a loopback TEST_DATABASE_URL (the test-database guard refuses anything else); without one the check fails
 * closed unless OPSIQ_PREPUSH_STATIC_ONLY=1. --no-run performs only the static pairing check. Exit 0 = ok or unchanged; 1 = violation or test failure.
 */
import { execFileSync, spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { evaluatePairing, FREEZE_TEST_PATH } from "./lib/deployment-suppression-pairing.mjs";

const args = process.argv.slice(2);
const noRun = args.includes("--no-run");
const baseRef = args.find((a) => !a.startsWith("--")) || "origin/main";
const git = (...a) => execFileSync("git", a, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });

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
