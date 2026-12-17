#!/usr/bin/env node
/**
 * Branch-specific secondary deployment suppression (website acquisition candidate).
 *
 * Composed in vercel.json as:
 *   node scripts/vercel-ignore-candidate-guard.mjs || node scripts/vercel-ignore-build.mjs
 *
 * EXIT CODE CONTRACT (Vercel Ignored Build Step; same inversion as vercel-ignore-build.mjs):
 *   exit 0 — SKIP: the build ref is EXACTLY the guarded candidate branch.
 *   exit 1 — defer to the shared script (`||` then runs scripts/vercel-ignore-build.mjs unchanged).
 *
 * Fail-safe: a missing, empty, non-string, padded, differently-cased, prefixed or
 * otherwise malformed VERCEL_GIT_COMMIT_REF never matches, so every other branch
 * (including main) behaves exactly as it did before this guard existed.
 *
 * Scope: this guard can only PREVENT the build from starting (Vercel records the
 * deployment as CANCELED). It does not stop a deployment created by a path that
 * bypasses the ignore step, and it does not cancel a build already running.
 * The primary control remains git.deploymentEnabled in vercel.json.
 */

export const GUARDED_BRANCH = 'claude/opsiq-website-acquisition-hiy8vb';

/** @param {unknown} ref @returns {boolean} true only for an exact match */
export function isGuardedBranch(ref) {
  return typeof ref === 'string' && ref === GUARDED_BRANCH;
}

import { fileURLToPath } from 'url';
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  process.exit(isGuardedBranch(process.env.VERCEL_GIT_COMMIT_REF) ? 0 : 1);
}
