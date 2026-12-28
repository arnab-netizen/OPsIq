/**
 * Pins the DB Verification job cap so a cancelled-by-timeout run cannot recur silently and the fix cannot be
 * quietly neutralised. The cap decided the result of runs 52136504830 and 52255732930 (cancelled at about 40m
 * with every completed step green and later mandatory proofs unexecuted). Reads the real workflow file; nothing
 * is mocked. Analysis: docs/opsiq/ci/DB_VERIFICATION_CAPACITY.md
 */
import { describe, it, expect } from "vitest";
import { readFileSync, existsSync } from "fs";
import { join } from "path";
import YAML from "js-yaml";

const root = join(__dirname, "..", "..", "..");
type Step = { name?: string; "continue-on-error"?: boolean; "timeout-minutes"?: number };
type Job = { "timeout-minutes"?: number; steps?: Step[]; needs?: string | string[]; if?: string };
const wf = YAML.load(readFileSync(join(root, ".github", "workflows", "ci.yml"), "utf8")) as { jobs: Record<string, Job> };
const dbVerify = wf.jobs["db-verify"];

const MIN_JOB_MINUTES = 55;
const MANDATORY = ["Mandatory runtime-proof suite", "Restore portability proof on PostgreSQL 18", "QBO erasure DB proof", "Runtime least-privilege role DB proof", "GSC ingestion role DB proof", "PgBouncer transaction-pooling DB proof"];

describe("CI capacity: DB Verification has room to finish", () => {
  it("the job exists and the cap is at least 55 minutes (the worst measured run was 40m 12s)", () => {
    expect(dbVerify).toBeDefined();
    expect(dbVerify["timeout-minutes"]).toBeGreaterThanOrEqual(MIN_JOB_MINUTES);
  });

  it("no step in the job carries its own cap below the job cap (a lower step cap would re-create the same wall)", () => {
    for (const s of dbVerify.steps ?? []) {
      if (s["timeout-minutes"] !== undefined) expect(s["timeout-minutes"], s.name).toBeGreaterThanOrEqual(MIN_JOB_MINUTES);
    }
  });

  it("every mandatory proof is still present and still blocking", () => {
    const steps = dbVerify.steps ?? [];
    for (const needle of MANDATORY) {
      const step = steps.find((s) => s.name?.includes(needle));
      expect(step, `missing mandatory step: ${needle}`).toBeDefined();
      expect(step?.["continue-on-error"] ?? false, needle).toBe(false);
    }
  });

  it("branch-protection still depends on db-verify (the cap change must not remove the gate)", () => {
    const needs = wf.jobs["branch-protection"].needs;
    expect([needs].flat()).toContain("db-verify");
  });

  it("the capacity record exists and states what the change does not fix and which proofs did not execute", () => {
    const doc = join(root, "docs", "opsiq", "ci", "DB_VERIFICATION_CAPACITY.md");
    expect(existsSync(doc)).toBe(true);
    const text = readFileSync(doc, "utf8");
    expect(text).toMatch(/does \*\*not\*\* explain or fix the variance/);
    expect(text).toMatch(/never executed/);
    expect(text).toMatch(/not "passed"/);
  });
});
