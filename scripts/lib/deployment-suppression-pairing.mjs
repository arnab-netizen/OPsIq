/**
 * Pure logic for the deployment-suppression pairing check (recurrence guard).
 *
 * Defect class it prevents: a change to vercel.json `git.deploymentEnabled` (a new branch suppression, or any other
 * edit) that is NOT accompanied by the matching update of the exact-key regression test
 * src/__tests__/deployment/vercel-release-hold-freeze.test.ts. The class recurred (PR #754: the vercel.json entry was added,
 * the test's exact key list was not, and CI failed) because the pairing was only enforced by CI after the push.
 *
 * Rules (all must hold when the deploymentEnabled map differs from the base):
 *  1. the freeze test file is among the changed files;
 *  2. the test's exact `Object.keys(rules).sort()).toEqual([...])` list equals the current sorted keys;
 *  3. every current key has an explicit `expect(rules[key]).toBe(false)` (or `rules.main`) assertion;
 *  4. no value is `true` (RELEASE_HOLD: nothing may be re-enabled by this change).
 * No effect when the map is unchanged. It never weakens the freeze test; it only requires the test to move with the config.
 */
export const FREEZE_TEST_PATH = "src/__tests__/deployment/vercel-release-hold-freeze.test.ts";

const rulesOf = (config) => (config && config.git && config.git.deploymentEnabled) || {};

export function deploymentRulesChanged(baseConfig, headConfig) {
  const a = rulesOf(baseConfig);
  const b = rulesOf(headConfig);
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  return [...keys].some((k) => a[k] !== b[k]);
}

export function evaluatePairing({ baseConfig, headConfig, changedFiles, testSource }) {
  if (!deploymentRulesChanged(baseConfig, headConfig)) return { ok: true, changed: false, problems: [] };
  const rules = rulesOf(headConfig);
  const keys = Object.keys(rules).sort();
  const problems = [];
  if (!changedFiles.includes(FREEZE_TEST_PATH)) {
    problems.push(`vercel.json git.deploymentEnabled changed but ${FREEZE_TEST_PATH} was not updated in the same change.`);
  }
  const m = /Object\.keys\(rules\)\.sort\(\)\)\.toEqual\(\[([^\]]*)\]\)/.exec(testSource || "");
  if (!m) {
    problems.push("The freeze test no longer contains its exact-key list (Object.keys(rules).sort()).toEqual([...])); it must not be removed.");
  } else {
    const listed = [...m[1].matchAll(/"([^"]+)"/g)].map((x) => x[1]);
    const missing = keys.filter((k) => !listed.includes(k));
    const extra = listed.filter((k) => !keys.includes(k));
    if (missing.length || extra.length) problems.push(`Exact-key list differs from vercel.json (missing in test: ${missing.join(", ") || "none"}; not in vercel.json: ${extra.join(", ") || "none"}).`);
  }
  for (const k of keys) {
    const asserted = k === "main" ? /rules\.main\)\.toBe\(false\)|deploymentEnabled\?\.main\)\.toBe\(false\)/.test(testSource || "") : (testSource || "").includes(`rules["${k}"]).toBe(false)`);
    if (!asserted) problems.push(`No explicit assertion that "${k}" is false in the freeze test.`);
    if (rules[k] !== false) problems.push(`"${k}" is not false (RELEASE_HOLD: a suppression change must not enable deployment).`);
  }
  return { ok: problems.length === 0, changed: true, problems };
}

/**
 * Pushed-branch rule (added after the PR #757 reconcile incident): the commit being pushed must itself carry a
 * `false` git.deploymentEnabled entry for its own branch, otherwise Vercel builds a Preview for it. The pairing rules
 * above only fire when the map differs from the base, so a commit that simply omits its own key passed unnoticed.
 */
export const ZERO_SHA = /^0+$/;

export function evaluatePushedBranchSuppression({ branch, headConfig }) {
  const rules = rulesOf(headConfig);
  const problems = [];
  if (!Object.prototype.hasOwnProperty.call(rules, branch)) {
    problems.push(`Pushed branch "${branch}" has no git.deploymentEnabled entry in the commit being pushed; Vercel would build a Preview for it. Add "${branch}": false to vercel.json (with the freeze-test update) and commit both before pushing.`);
  } else if (rules[branch] !== false) {
    problems.push(`Pushed branch "${branch}" is not false in the commit being pushed (RELEASE_HOLD: deployment must stay suppressed).`);
  }
  return { ok: problems.length === 0, problems };
}
