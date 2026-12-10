#!/usr/bin/env node
/**
 * Repository Stop hook: blocks a PREMATURE stop while authorised actionable work remains.
 *
 * Contract (official Claude Code hooks reference, Stop event): stdin JSON carries `session_id`,
 * `stop_hook_active`, `last_assistant_message`; stdout `{"decision":"block","reason":"..."}` keeps the
 * model working; no decision allows the stop; Stop takes no matcher. Claude Code additionally caps
 * consecutive Stop-hook continuations (default 8, reset by any tool call).
 *
 * Source of truth: `.claude/active-state.json` -> `stop_control` (the existing checkpoint file; no new ledger):
 *   { state: "CONTINUE" | "OWNER_BLOCKED" | "EXTERNAL_BLOCKED" | "RESOURCE_INTERVENTION" | "COMPLETE",
 *     actionable_work: string[], next_action: string, stopping_record: string }
 *
 * Decision table (evaluated in order):
 *   1. Resource pressure measured now (disk >= 85% or < 5 GB free, memory available < 15%) -> ALLOW (safe stop).
 *   2. Missing/unreadable/invalid state -> ALLOW (fail open: never trap a session on a broken control file).
 *   3. state COMPLETE -> ALLOW, but only if actionable_work is empty (else BLOCK: inconsistent record).
 *   4. state RESOURCE_INTERVENTION -> ALLOW (checkpoint already recorded by the model).
 *   5. state OWNER_BLOCKED / EXTERNAL_BLOCKED with empty actionable_work AND a non-empty stopping_record -> ALLOW.
 *   6. Otherwise (CONTINUE, or any non-empty actionable_work) -> BLOCK with the recorded next action.
 * Loop bounds: ALLOW when the same (state, work, HEAD) fingerprint has already been blocked MAX_UNCHANGED times
 * (repeated unchanged attempt), and when stop_hook_active is true with an unchanged fingerprint.
 *
 * Limitations (recorded, not hidden): this hook can only read what the model recorded; it cannot prove the
 * recorded work list is complete. It does not fire on user interrupt (the owner can always stop) or API errors.
 * Behaviour in non-interactive (-p) and remote sessions is not documented for Stop; the same rules are also
 * enforced as written instructions in CLAUDE.md.
 */
import { readFileSync, writeFileSync, existsSync, mkdirSync, statfsSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { tmpdir, totalmem, freemem } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

export const MAX_UNCHANGED = 2;

export function measureResources(dir = process.cwd()) {
  const out = { disk_used_pct: null, disk_free_gb: null, mem_available_pct: null };
  try {
    const s = statfsSync(dir);
    const total = s.blocks * s.bsize;
    const free = s.bavail * s.bsize;
    out.disk_used_pct = Math.round(((total - free) / total) * 100);
    out.disk_free_gb = Math.round((free / 1024 ** 3) * 10) / 10;
  } catch { /* UNKNOWN stays null */ }
  try {
    out.mem_available_pct = Math.round((freemem() / totalmem()) * 100);
  } catch { /* UNKNOWN stays null */ }
  return out;
}

export function resourceIntervention(r) {
  if (r.disk_used_pct !== null && r.disk_used_pct >= 85) return 'disk utilisation >= 85%';
  if (r.disk_free_gb !== null && r.disk_free_gb < 5) return 'free disk < 5 GB';
  if (r.mem_available_pct !== null && r.mem_available_pct < 15) return 'available memory < 15%';
  return null;
}

/** Pure decision. `seenUnchanged` = how many times this exact fingerprint was already blocked. */
export function decide({ state, resources, stopHookActive = false, seenUnchanged = 0 }) {
  const pressure = resourceIntervention(resources ?? {});
  if (pressure) return { allow: true, why: `mandatory resource intervention (${pressure}): checkpoint and stop safely` };
  if (!state || typeof state !== 'object') return { allow: true, why: 'no readable stop_control record (fail open)' };
  const work = Array.isArray(state.actionable_work) ? state.actionable_work.filter(Boolean) : [];
  const st = String(state.state ?? '');
  const record = String(state.stopping_record ?? '').trim();
  let verdict;
  if (st === 'COMPLETE') {
    verdict = work.length === 0 ? { allow: true, why: 'all acceptance conditions recorded as satisfied' }
      : { allow: false, why: `state COMPLETE but ${work.length} actionable item(s) still recorded` };
  } else if (st === 'RESOURCE_INTERVENTION') {
    verdict = { allow: true, why: 'resource intervention recorded; checkpoint saved' };
  } else if ((st === 'OWNER_BLOCKED' || st === 'EXTERNAL_BLOCKED') && work.length === 0 && record) {
    verdict = { allow: true, why: `${st} with no independent authorised work and a stopping record` };
  } else if (st === 'OWNER_BLOCKED' || st === 'EXTERNAL_BLOCKED') {
    verdict = { allow: false, why: `${st} but ${work.length ? work.length + ' independent actionable item(s) remain' : 'no stopping record'}` };
  } else if (st === 'CONTINUE' || work.length > 0) {
    verdict = { allow: false, why: 'authorised actionable work remains' };
  } else {
    verdict = { allow: true, why: `unrecognised state "${st}" with no actionable work (fail open)` };
  }
  if (!verdict.allow && (seenUnchanged >= MAX_UNCHANGED || (stopHookActive && seenUnchanged >= 1))) {
    return { allow: true, why: `loop bound: identical blocked state repeated ${seenUnchanged}x without change; stopping to avoid an unproductive loop` };
  }
  return verdict;
}

function fingerprint(state, head) {
  return createHash('sha256').update(JSON.stringify([state?.state, state?.actionable_work, state?.next_action, head])).digest('hex').slice(0, 16);
}

function readStdin() {
  try { return JSON.parse(readFileSync(0, 'utf8') || '{}'); } catch { return {}; }
}

function main() {
  const input = readStdin();
  const root = resolve(process.env.CLAUDE_PROJECT_DIR || process.cwd());
  let state = null;
  try { state = JSON.parse(readFileSync(join(root, '.claude', 'active-state.json'), 'utf8')).stop_control ?? null; } catch { /* fail open */ }
  let head = 'unknown';
  try { head = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim(); } catch { /* unknown */ }
  const dir = join(tmpdir(), 'opsiq-stop-hook');
  const file = join(dir, `${String(input.session_id || 'nosession').replace(/[^A-Za-z0-9_-]/g, '')}.json`);
  let counter = { fp: '', n: 0 };
  try { if (existsSync(file)) counter = JSON.parse(readFileSync(file, 'utf8')); } catch { /* reset */ }
  const fp = fingerprint(state, head);
  const seen = counter.fp === fp ? counter.n : 0;
  const v = decide({ state, resources: measureResources(root), stopHookActive: Boolean(input.stop_hook_active), seenUnchanged: seen });
  if (v.allow) { process.exit(0); }
  try { mkdirSync(dir, { recursive: true }); writeFileSync(file, JSON.stringify({ fp, n: seen + 1 })); } catch { /* best effort */ }
  const next = state?.next_action ? ` Next recorded action: ${state.next_action}` : '';
  const items = Array.isArray(state?.actionable_work) && state.actionable_work.length ? ` Actionable: ${state.actionable_work.slice(0, 5).join(' | ')}.` : '';
  process.stdout.write(JSON.stringify({ decision: 'block', reason: `Stop blocked (${v.why}).${items}${next} Continue the authorised work, or update .claude/active-state.json stop_control with a genuine stopping record (OWNER_BLOCKED/EXTERNAL_BLOCKED/RESOURCE_INTERVENTION/COMPLETE) if no authorised independent work remains.` }));
  process.exit(0);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
