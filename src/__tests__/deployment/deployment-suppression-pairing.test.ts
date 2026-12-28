import { describe, it, expect } from "vitest";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
// @ts-expect-error - plain ESM module shared with the pre-push script
import { evaluatePairing, evaluatePushedBranchSuppression, deploymentRulesChanged, FREEZE_TEST_PATH } from "../../../scripts/lib/deployment-suppression-pairing.mjs";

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

/**
 * Recurrence guard for the PR #757 reconcile incident: a merge commit recorded main's vercel.json without the branch's own
 * entry (the entry existed only in the working tree). The pairing rules were silent because the map matched the base, and the
 * guard read the working tree, so Vercel built a Preview for the pushed commit.
 */
describe("pushed-branch suppression (PR #757 reconcile incident)", () => {
  it("REGRESSION: a pushed commit without its own branch key fails", () => {
    const r = evaluatePushedBranchSuppression({ branch: "claude/new", headConfig: base });
    expect(r.ok).toBe(false);
    expect(r.problems.join(" ")).toMatch(/no git\.deploymentEnabled entry/);
  });
  it("passes when the pushed commit carries the branch key set to false", () => {
    expect(evaluatePushedBranchSuppression({ branch: "claude/new", headConfig: headWithNew }).ok).toBe(true);
  });
  it("fails when the branch key is not false (RELEASE_HOLD)", () => {
    const r = evaluatePushedBranchSuppression({ branch: "claude/new", headConfig: cfg({ main: false, "claude/new": true }) });
    expect(r.ok).toBe(false);
    expect(r.problems.join(" ")).toMatch(/not false/);
  });
  it("does not treat inherited object properties as an entry", () => {
    expect(evaluatePushedBranchSuppression({ branch: "constructor", headConfig: base }).ok).toBe(false);
  });
});

describe("pre-push CLI evaluates the pushed commit, not the working tree", () => {
  const script = path.resolve(process.cwd(), "scripts/check-deployment-suppression-pairing.mjs");
  const freeze = (keys: string[]) => source(keys, keys.filter((k) => k !== "main"));
  function repoWith(commitCfg: Record<string, boolean>, workingCfg?: Record<string, boolean>) {
    const dir = mkdtempSync(path.join(tmpdir(), "opsiq-prepush-"));
    const run = (...a: string[]) => execFileSync("git", a, { cwd: dir, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
    run("init", "-q", "-b", "main");
    run("config", "user.email", "t@example.invalid");
    run("config", "user.name", "t");
    mkdirSync(path.join(dir, path.dirname(FREEZE_TEST_PATH)), { recursive: true });
    const write = (c: Record<string, boolean>) => {
      writeFileSync(path.join(dir, "vercel.json"), JSON.stringify(cfg(c)));
      writeFileSync(path.join(dir, FREEZE_TEST_PATH), freeze(Object.keys(c).sort()));
    };
    write({ main: false });
    run("add", "-A");
    run("commit", "-q", "-m", "base");
    run("checkout", "-q", "-b", "claude/topic");
    write(commitCfg);
    run("add", "-A");
    run("commit", "-q", "--allow-empty", "-m", "topic");
    if (workingCfg) write(workingCfg);
    return { dir, sha: run("rev-parse", "HEAD").trim() };
  }
  function push(dir: string, sha: string) {
    return spawnSync("node", [script, "main", "--pre-push", "--no-run"], {
      cwd: dir,
      encoding: "utf8",
      input: `refs/heads/claude/topic ${sha} refs/heads/claude/topic ${"0".repeat(40)}\n`,
    });
  }

  it("REGRESSION: blocks a commit lacking its own key even though the map equals the base", () => {
    const { dir, sha } = repoWith({ main: false });
    try {
      const r = push(dir, sha);
      expect(r.status).toBe(1);
      expect(r.stderr).toMatch(/claude\/topic: Pushed branch "claude\/topic" has no git\.deploymentEnabled entry/);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
  it("REGRESSION: blocks when only the working tree carries the key (tested tree differs from the pushed commit)", () => {
    const { dir, sha } = repoWith({ main: false }, { main: false, "claude/topic": false });
    try {
      const r = push(dir, sha);
      expect(r.status).toBe(1);
      expect(r.stderr).toMatch(/no git\.deploymentEnabled entry/);
      expect(r.stderr).toMatch(/working tree differs from the commit being pushed/);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
  it("allows a paired commit that carries its own false key", () => {
    const { dir, sha } = repoWith({ main: false, "claude/topic": false });
    try {
      const r = push(dir, sha);
      expect(r.stderr).toBe("");
      expect(r.status).toBe(0);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
  it("ignores branch deletions and tags", () => {
    const { dir, sha } = repoWith({ main: false });
    try {
      const r = spawnSync("node", [script, "main", "--pre-push", "--no-run"], {
        cwd: dir, encoding: "utf8",
        input: `(delete) ${"0".repeat(40)} refs/heads/claude/topic ${sha}\nrefs/tags/v1 ${sha} refs/tags/v1 ${"0".repeat(40)}\n`,
      });
      expect(r.status).toBe(0);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});

/**
 * Confirmed residual control defect (independent reproduction on the merged #759 scripts): presenting a NON-HEAD branch to
 * the pre-push script passed static validation, then the executable stage inspected the checked-out tree (main), concluded the
 * suppression map was unchanged and returned 0 without ever running the freeze test against the pushed tree.
 */
describe("pre-push CLI: executable validation applies to the pushed tree or fails closed (non-HEAD and multi-ref pushes)", () => {
  const script = path.resolve(process.cwd(), "scripts/check-deployment-suppression-pairing.mjs");
  const zero = "0".repeat(40);
  const freeze = (keys: string[]) => source(keys, keys.filter((k) => k !== "main"));
  /** main is checked out; each given branch is a separate, never-checked-out line with its own paired suppression key. */
  function repo(branches: string[]) {
    const dir = mkdtempSync(path.join(tmpdir(), "opsiq-prepush-nonhead-"));
    const run = (...a: string[]) => execFileSync("git", a, { cwd: dir, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
    run("init", "-q", "-b", "main"); run("config", "user.email", "t@example.invalid"); run("config", "user.name", "t");
    mkdirSync(path.join(dir, path.dirname(FREEZE_TEST_PATH)), { recursive: true });
    const write = (keys: string[]) => {
      const rules: Record<string, boolean> = Object.fromEntries(keys.map((k) => [k, false]));
      writeFileSync(path.join(dir, "vercel.json"), JSON.stringify(cfg(rules)));
      writeFileSync(path.join(dir, FREEZE_TEST_PATH), freeze([...keys].sort()));
    };
    write(["main"]); run("add", "-A"); run("commit", "-q", "-m", "base");
    const shas: Record<string, string> = {};
    for (const b of branches) {
      run("checkout", "-q", "-b", b, "main"); write(["main", b]); run("add", "-A"); run("commit", "-q", "-m", b);
      shas[b] = run("rev-parse", "HEAD").trim();
    }
    run("checkout", "-q", "main");
    return { dir, shas, run };
  }
  // No loopback test database in the child environment: any path that reaches the executable stage must fail closed, never pass.
  const childEnv = () => { const e = { ...process.env }; delete e.TEST_DATABASE_URL; delete e.OPSIQ_PREPUSH_STATIC_ONLY; return e; };
  const push = (dir: string, refs: Array<[string, string]>) =>
    spawnSync("node", [script, "main", "--pre-push"], {
      cwd: dir, encoding: "utf8", env: childEnv(),
      input: refs.map(([b, sha]) => `refs/heads/${b} ${sha} refs/heads/${b} ${zero}`).join("\n") + "\n",
    });

  it("REGRESSION: a paired non-HEAD branch is not accepted on static evidence alone while main is checked out", () => {
    const { dir, shas } = repo(["claude/topic"]);
    try {
      const r = push(dir, [["claude/topic", shas["claude/topic"]]]);
      expect(r.status).toBe(1);
      expect(r.stderr).toMatch(/claude\/topic: .*not the checked-out HEAD/);
      expect(r.stderr).toMatch(/Check out claude\/topic/);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  it("REGRESSION: a multi-ref push cannot satisfy the executable check for a branch other than HEAD", () => {
    const { dir, shas, run } = repo(["claude/one", "claude/two"]);
    try {
      run("checkout", "-q", "claude/one");
      const r = push(dir, [["claude/one", shas["claude/one"]], ["claude/two", shas["claude/two"]]]);
      expect(r.status).toBe(1);
      expect(r.stderr).toMatch(/claude\/two: .*not the checked-out HEAD/);
      expect(r.stderr).not.toMatch(/claude\/one: .*not the checked-out HEAD/);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  it("does not claim success for a HEAD push when the executable stage cannot run (fails closed, no test database)", () => {
    const { dir, shas, run } = repo(["claude/topic"]);
    try {
      run("checkout", "-q", "claude/topic");
      const r = push(dir, [["claude/topic", shas["claude/topic"]]]);
      expect(r.status).toBe(1);
      expect(r.stderr).toMatch(/freeze test must pass locally/);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  it("a non-HEAD ref whose suppression map equals the base needs no executable stage (its own key already exists on main)", () => {
    const { dir, run } = repo([]);
    try {
      run("checkout", "-q", "-b", "main-copy"); run("checkout", "-q", "main");
      const sha = run("rev-parse", "main-copy").trim();
      const base = JSON.parse(run("show", "main:vercel.json"));
      expect(Object.keys(base.git.deploymentEnabled)).toContain("main");
      const r = spawnSync("node", [script, "main", "--pre-push"], { cwd: dir, encoding: "utf8", env: childEnv(), input: `refs/heads/main ${sha} refs/heads/main ${zero}\n` });
      expect(r.status).toBe(0);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});

