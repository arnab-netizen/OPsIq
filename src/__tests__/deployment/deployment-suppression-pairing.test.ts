import { describe, it, expect } from "vitest";
// @ts-expect-error - plain ESM module shared with the pre-push script
import { evaluatePairing, deploymentRulesChanged, FREEZE_TEST_PATH } from "../../../scripts/lib/deployment-suppression-pairing.mjs";

/**
 * Recurrence guard for the PR #754 incident: vercel.json git.deploymentEnabled gained an entry, the exact-key
 * regression test did not, CI failed after the push. These tests pin the pre-push pairing rules.
 */
const cfg = (rules: Record<string, boolean>) => ({ git: { deploymentEnabled: rules } });
const source = (keys: string[], asserted: string[]) =>
  [
    "expect(rules.main).toBe(false);",
    ...asserted.map((k) => `expect(rules["${k}"]).toBe(false);`),
    `expect(Object.keys(rules).sort()).toEqual([${keys.map((k) => `"${k}"`).join(", ")}]);`,
  ].join("\n");

const base = cfg({ main: false, "claude/a": false });
const headWithNew = cfg({ main: false, "claude/a": false, "claude/new": false });
const keysNew = ["claude/a", "claude/new", "main"];

describe("deployment suppression pairing (pre-push recurrence guard)", () => {
  it("is a no-op when the suppression map is unchanged", () => {
    expect(deploymentRulesChanged(base, base)).toBe(false);
    expect(evaluatePairing({ baseConfig: base, headConfig: base, changedFiles: [], testSource: "" })).toMatchObject({ ok: true, changed: false });
  });

  it("REGRESSION (PR #754): a new suppression entry without the test update fails with all three problems", () => {
    const r = evaluatePairing({ baseConfig: base, headConfig: headWithNew, changedFiles: ["vercel.json"], testSource: source(["claude/a", "main"], ["claude/a"]) });
    expect(r.ok).toBe(false);
    expect(r.problems.join(" ")).toMatch(/was not updated/);
    expect(r.problems.join(" ")).toMatch(/missing in test: claude\/new/);
    expect(r.problems.join(" ")).toMatch(/No explicit assertion that "claude\/new" is false/);
  });

  it("passes when the test file moves with the config, lists the exact keys and asserts the new key false", () => {
    const r = evaluatePairing({ baseConfig: base, headConfig: headWithNew, changedFiles: ["vercel.json", FREEZE_TEST_PATH], testSource: source(keysNew, ["claude/a", "claude/new"]) });
    expect(r).toMatchObject({ ok: true, changed: true, problems: [] });
  });

  it("fails when the test file is touched but the exact-key list was not updated", () => {
    const r = evaluatePairing({ baseConfig: base, headConfig: headWithNew, changedFiles: ["vercel.json", FREEZE_TEST_PATH], testSource: source(["claude/a", "main"], ["claude/a", "claude/new"]) });
    expect(r.ok).toBe(false);
    expect(r.problems.join(" ")).toMatch(/missing in test: claude\/new/);
  });

  it("fails when the exact-key list lists a key that is no longer in vercel.json", () => {
    const r = evaluatePairing({ baseConfig: headWithNew, headConfig: base, changedFiles: ["vercel.json", FREEZE_TEST_PATH], testSource: source(keysNew, ["claude/a"]) });
    expect(r.ok).toBe(false);
    expect(r.problems.join(" ")).toMatch(/not in vercel.json: claude\/new/);
  });

  it("fails when the exact-key assertion was deleted from the test", () => {
    const r = evaluatePairing({ baseConfig: base, headConfig: headWithNew, changedFiles: ["vercel.json", FREEZE_TEST_PATH], testSource: 'expect(rules.main).toBe(false);' });
    expect(r.ok).toBe(false);
    expect(r.problems.join(" ")).toMatch(/exact-key list/);
  });

  it("RELEASE_HOLD: an entry set to true is rejected even if the test was updated", () => {
    const head = cfg({ main: false, "claude/a": false, "claude/new": true });
    const r = evaluatePairing({ baseConfig: base, headConfig: head, changedFiles: ["vercel.json", FREEZE_TEST_PATH], testSource: source(keysNew, ["claude/a", "claude/new"]) });
    expect(r.ok).toBe(false);
    expect(r.problems.join(" ")).toMatch(/"claude\/new" is not false/);
  });

  it("the repository's current vercel.json and freeze test satisfy the pairing rules", async () => {
    const { readFileSync } = await import("node:fs");
    const { join } = await import("node:path");
    const head = JSON.parse(readFileSync(join(process.cwd(), "vercel.json"), "utf8"));
    const testSource = readFileSync(join(process.cwd(), FREEZE_TEST_PATH), "utf8");
    // Treated as changed (empty base) so every rule is evaluated against the real files.
    expect(evaluatePairing({ baseConfig: {}, headConfig: head, changedFiles: [FREEZE_TEST_PATH], testSource })).toMatchObject({ ok: true, problems: [] });
  });
});
