#!/usr/bin/env node
/**
 * Repository Stop hook: blocks a PREMATURE stop while authorised actionable work remains.
 *
 * Official contract (Claude Code hooks reference, Stop event): stdin JSON carries `session_id`,
 * `stop_hook_active`, `last_assistant_message`; stdout `{"decision":"block","reason":"..."}` keeps the model
 * working; no decision allows the stop; Stop takes no matcher; Claude Code itself caps consecutive Stop-hook
 * continuations (default 8, reset by any tool call).
 *
 * Source of truth: `.claude/active-state.json` -> `stop_control` (existing checkpoint file; no new ledger). The hook does
 * NOT trust the model's words alone; each permissive state needs structured evidence AND, where possible, an executed check:
 *   COMPLETE               -> acceptance_evidence[] with an accepted level (ACCEPTED | REAL_OUTCOME_PROVEN | HOSTED_PROVEN),
 *                             empty actionable_work, `validate-stage-acceptance --stage all --mode closure` exits 0, and
 *                             the acceptance ledger holds no `status: PENDING` bundle.
 *   OWNER_BLOCKED /
 *   EXTERNAL_BLOCKED       -> empty actionable_work and blockers[] where every entry has kind (OWNER|EXTERNAL), dependency,
 *                             authority_source, evidence.ref (+ evidence.type) and a non-empty `blocks` list.
 *   RESOURCE_INTERVENTION  -> resources measured NOW at a mandatory-intervention threshold, OR execution_limit {kind, evidence}.
 *   BLOCKED_EXECUTION_LIMIT-> a recorded loop-bound / execution limit (never completion); permits stop.
 *   CONTINUE / anything with actionable work, or any malformed state -> BLOCK.
 * Missing or invalid state is an explicit CONTROL FAILURE: it blocks (bounded) and, once the bound is hit, is recorded as
 * BLOCKED_EXECUTION_LIMIT (never as completion).
 * Loop bounds: the same (state, work, blockers, HEAD) fingerprint blocked MAX_UNCHANGED times, or once when stop_hook_active,
 * permits the stop. With actionable work recorded this is UNPRODUCTIVE_REPETITION: the state and work list are preserved and the
 * next changed fingerprint blocks again; otherwise BLOCKED_EXECUTION_LIMIT is written into stop_control (or a tmp marker if the file is unusable).
 * Memory headroom uses the container cgroup limit when one is set (v2 then v1), else /proc/meminfo MemAvailable, else
 * os.freemem(); the lowest known percentage wins. Every invocation appends a line to <tmp>/opsiq-stop-hook/invocations.jsonl
 * so real runtime invocation by Claude Code can be verified, not assumed.
 *
 * Limitations (recorded, not hidden): the hook cannot prove the work list is complete or that blocker evidence refs are true
 * (no network); it does not fire on user interrupt or API errors; Stop behaviour in -p/remote sessions is undocumented, so the
 * same rules are also written in CLAUDE.md.
 */
import { readFileSync, writeFileSync, existsSync, mkdirSync, statfsSync, appendFileSync } from 'node:fs';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { tmpdir, totalmem, freemem } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

export const MAX_UNCHANGED = 2;
export const ACCEPTED_LEVELS = ['ACCEPTED', 'REAL_OUTCOME_PROVEN', 'HOSTED_PROVEN'];
const BLOCKER_KINDS = ['OWNER', 'EXTERNAL'];
const LIMIT_STATES = ['BLOCKED_EXECUTION_LIMIT'];

function readNum(p) { try { return Number(readFileSync(p, 'utf8').trim()); } catch { return NaN; } }

export function measureResources(dir = process.cwd()) {
  const out = { disk_used_pct: null, disk_free_gb: null, mem_available_pct: null, mem_source: 'UNKNOWN' };
  try {
    const s = statfsSync(dir);
    const total = s.blocks * s.bsize, free = s.bavail * s.bsize;
    out.disk_used_pct = Math.round(((total - free) / total) * 100);
    out.disk_free_gb = Math.round((free / 1024 ** 3) * 10) / 10;
  } catch { /* UNKNOWN */ }
  const cands = [];
  try {
    const m = /MemAvailable:\s+(\d+) kB/.exec(readFileSync('/proc/meminfo', 'utf8'));
    if (m) cands.push({ pct: (Number(m[1]) * 1024 / totalmem()) * 100, src: 'proc-meminfo' });
  } catch { /* none */ }
  if (!cands.length) { try { cands.push({ pct: (freemem() / totalmem()) * 100, src: 'os-freemem' }); } catch { /* none */ } }
  const v2max = readNum('/sys/fs/cgroup/memory.max'), v2cur = readNum('/sys/fs/cgroup/memory.current');
  const v1max = readNum('/sys/fs/cgroup/memory/memory.limit_in_bytes'), v1cur = readNum('/sys/fs/cgroup/memory/memory.usage_in_bytes');
  for (const [max, cur, src] of [[v2max, v2cur, 'cgroup-v2'], [v1max, v1cur, 'cgroup-v1']]) {
    if (Number.isFinite(max) && Number.isFinite(cur) && max > 0 && max < totalmem() * 1.01) cands.push({ pct: ((max - cur) / max) * 100, src });
  }
  if (cands.length) { const best = cands.reduce((a, b) => (b.pct < a.pct ? b : a)); out.mem_available_pct = Math.round(best.pct); out.mem_source = best.src; }
  return out;
}

export function resourceIntervention(r = {}) {
  if (r.disk_used_pct != null && r.disk_used_pct >= 85) return 'disk utilisation >= 85%';
  if (r.disk_free_gb != null && r.disk_free_gb < 5) return 'free disk < 5 GB';
  if (r.mem_available_pct != null && r.mem_available_pct < 15) return 'available memory < 15%';
  return null;
}

const nonEmpty = (v) => typeof v === 'string' && v.trim().length > 0;

export function validateBlockers(blockers) {
  if (!Array.isArray(blockers) || blockers.length === 0) return 'no structured blockers[]';
  for (const [i, b] of blockers.entries()) {
    if (!b || typeof b !== 'object') return `blockers[${i}] is not an object`;
    if (!BLOCKER_KINDS.includes(b.kind)) return `blockers[${i}].kind must be OWNER or EXTERNAL`;
    if (!nonEmpty(b.dependency)) return `blockers[${i}].dependency missing`;
    if (!nonEmpty(b.authority_source)) return `blockers[${i}].authority_source missing`;
    if (!b.evidence || !nonEmpty(b.evidence.type) || !nonEmpty(b.evidence.ref)) return `blockers[${i}].evidence {type, ref} missing`;
    if (!Array.isArray(b.blocks) || b.blocks.filter(nonEmpty).length === 0) return `blockers[${i}].blocks (deferred work) missing`;
  }
  return null;
}

export function validateCompleteEvidence(state, checks = {}) {
  const ev = state.acceptance_evidence;
  if (!Array.isArray(ev) || ev.length === 0) return 'no acceptance_evidence[]';
  for (const [i, e] of ev.entries()) {
    if (!e || !nonEmpty(e.requirement) || !nonEmpty(e.ref) || !ACCEPTED_LEVELS.includes(e.level)) return `acceptance_evidence[${i}] needs requirement, ref and level in ${ACCEPTED_LEVELS.join('|')}`;
  }
  if (checks.closureExitCode !== 0) return `acceptance closure validator did not pass (exit ${checks.closureExitCode ?? 'not run'})`;
  if (checks.ledgerPendingCount !== 0) return `acceptance ledger still holds ${checks.ledgerPendingCount ?? 'unknown'} PENDING bundle(s)`;
  return null;
}

/** Pure decision. checks = { closureExitCode, ledgerPendingCount }; seenUnchanged = prior identical blocks. */
export function decide({ state, resources, stopHookActive = false, seenUnchanged = 0, checks = {} }) {
  let verdict;
  const work = state && Array.isArray(state.actionable_work) ? state.actionable_work.filter(Boolean) : null;
  const st = state && typeof state === 'object' ? String(state.state ?? '') : '';
  const pressure = resourceIntervention(resources);
  let control = null;
  if (!state || typeof state !== 'object' || !st) {
    control = 'CONTROL FAILURE: stop_control missing or invalid';
    verdict = { allow: false, why: control };
  } else if (work === null) {
    control = 'CONTROL FAILURE: stop_control.actionable_work missing or not an array';
    verdict = { allow: false, why: control };
  } else if (pressure) {
    verdict = { allow: true, why: `mandatory resource intervention measured (${pressure}): checkpoint and stop safely` };
  } else if (LIMIT_STATES.includes(st)) {
    verdict = { allow: true, why: 'recorded BLOCKED_EXECUTION_LIMIT (not completion)' };
  } else if (st === 'COMPLETE') {
    const bad = work.length ? `${work.length} actionable item(s) still recorded` : validateCompleteEvidence(state, checks);
    verdict = bad ? { allow: false, why: `COMPLETE rejected: ${bad}` } : { allow: true, why: 'COMPLETE backed by acceptance evidence and executed closure checks' };
  } else if (st === 'RESOURCE_INTERVENTION') {
    const lim = state.execution_limit;
    verdict = lim && nonEmpty(lim.kind) && nonEmpty(lim.evidence)
      ? { allow: true, why: `documented execution limitation (${lim.kind})` }
      : { allow: false, why: 'RESOURCE_INTERVENTION rejected: no measured pressure and no documented execution_limit {kind, evidence}' };
  } else if (st === 'OWNER_BLOCKED' || st === 'EXTERNAL_BLOCKED') {
    const bad = work.length ? `${work.length} independent actionable item(s) remain` : validateBlockers(state.blockers);
    verdict = bad ? { allow: false, why: `${st} rejected: ${bad}` } : { allow: true, why: `${st} with structured blocker evidence and no independent authorised work` };
  } else if (st === 'CONTINUE' || work.length > 0) {
    verdict = { allow: false, why: 'authorised actionable work remains' };
  } else {
    control = `CONTROL FAILURE: unrecognised state "${st}"`;
    verdict = { allow: false, why: control };
  }
  if (!verdict.allow && (seenUnchanged >= MAX_UNCHANGED || (stopHookActive && seenUnchanged >= 1))) {
    return { allow: true, loopBound: true, control, why: `loop bound: identical blocked state repeated ${seenUnchanged}x; recorded as BLOCKED_EXECUTION_LIMIT (not completion)` };
  }
  return { ...verdict, control };
}

function fingerprint(state, head) {
  return createHash('sha256').update(JSON.stringify([state?.state, state?.actionable_work, state?.blockers, state?.next_action, head])).digest('hex').slice(0, 16);
}
function readStdin() { try { return JSON.parse(readFileSync(0, 'utf8') || '{}'); } catch { return {}; } }

function runChecks(root) {
  const checks = { closureExitCode: null, ledgerPendingCount: null };
  try {
    const r = spawnSync('node', ['scripts/validate-stage-acceptance.mjs', '--stage', 'all', '--mode', 'closure'], { cwd: root, timeout: 8000, stdio: 'ignore' });
    checks.closureExitCode = r.status;
  } catch { /* stays null */ }
  try {
    const y = readFileSync(join(root, 'docs/opsiq/status/REMAINING_STAGE_ACCEPTANCE.yaml'), 'utf8');
    checks.ledgerPendingCount = (y.match(/^\s*status:\s*"?PENDING"?\s*$/gm) || []).length;
  } catch { /* stays null */ }
  return checks;
}

function recordLimit(root, file, reason, priorState, hadActionableWork = false) {
  const stamp = new Date().toISOString();
  try {
    const p = join(root, '.claude', 'active-state.json');
    const doc = JSON.parse(readFileSync(p, 'utf8'));
    const prev = doc.stop_control && typeof doc.stop_control === 'object' ? doc.stop_control : {};
    // Unproductive repetition is not exhaustion: while authorised actionable work remains the recorded state is NOT
    // replaced by a sticky limit (which would permit every later stop, even after new progress). The bound only permits
    // THIS stop; the next changed fingerprint (new HEAD / next_action / work) blocks again.
    const keepState = hadActionableWork;
    doc.stop_control = { ...prev, ...(keepState ? {} : { state: 'BLOCKED_EXECUTION_LIMIT' }), loop_bound_record: { at: stamp, reason, prior_state: priorState ?? null, kind: keepState ? 'UNPRODUCTIVE_REPETITION' : 'EXECUTION_LIMIT', actionable_work_preserved: keepState } };
    writeFileSync(p, JSON.stringify(doc, null, 2));
    return 'active-state.json';
  } catch {
    try { writeFileSync(file.replace(/\.json$/, '.limit.json'), JSON.stringify({ state: 'BLOCKED_EXECUTION_LIMIT', at: stamp, reason })); } catch { /* best effort */ }
    return 'tmp marker (active-state.json unusable)';
  }
}

function main() {
  const input = readStdin();
  const root = resolve(process.env.CLAUDE_PROJECT_DIR || process.cwd());
  const dir = join(tmpdir(), 'opsiq-stop-hook');
  try { mkdirSync(dir, { recursive: true }); } catch { /* best effort */ }
  const file = join(dir, `${String(input.session_id || 'nosession').replace(/[^A-Za-z0-9_-]/g, '')}.json`);
  let state = null;
  try { state = JSON.parse(readFileSync(join(root, '.claude', 'active-state.json'), 'utf8')).stop_control ?? null; } catch { /* control failure path */ }
  let head = 'unknown';
  try { head = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim(); } catch { /* unknown */ }
  let counter = { fp: '', n: 0 };
  try { if (existsSync(file)) counter = JSON.parse(readFileSync(file, 'utf8')); } catch { /* reset */ }
  const fp = fingerprint(state, head);
  const seen = counter.fp === fp ? counter.n : 0;
  const needsChecks = state && state.state === 'COMPLETE';
  const v = decide({ state, resources: measureResources(root), stopHookActive: Boolean(input.stop_hook_active), seenUnchanged: seen, checks: needsChecks ? runChecks(root) : {} });
  const log = (extra = {}) => { try { appendFileSync(join(dir, 'invocations.jsonl'), JSON.stringify({ at: new Date().toISOString(), session: input.session_id ?? null, head, allow: v.allow, why: v.why, ...extra }) + '\n'); } catch { /* best effort */ } };
  if (v.allow) {
    const where = v.loopBound ? recordLimit(root, file, v.why, state?.state, Array.isArray(state?.actionable_work) && state.actionable_work.some(Boolean) && state?.state !== 'BLOCKED_EXECUTION_LIMIT') : undefined;
    log({ recorded_in: where });
    if (v.loopBound) process.stderr.write(`[stop-hook] ${v.why}; recorded in ${where}\n`);
    process.exit(0);
  }
  try { writeFileSync(file, JSON.stringify({ fp, n: seen + 1 })); } catch { /* best effort */ }
  log();
  const next = state?.next_action ? ` Next recorded action: ${state.next_action}` : '';
  const items = Array.isArray(state?.actionable_work) && state.actionable_work.length ? ` Actionable: ${state.actionable_work.slice(0, 5).join(' | ')}.` : '';
  process.stdout.write(JSON.stringify({ decision: 'block', reason: `Stop blocked (${v.why}).${items}${next} Continue the authorised work, or record a genuine stop in .claude/active-state.json stop_control: COMPLETE needs acceptance_evidence + passing closure checks; OWNER_BLOCKED/EXTERNAL_BLOCKED need structured blockers[] (kind, dependency, authority_source, evidence{type,ref}, blocks[]) and empty actionable_work; RESOURCE_INTERVENTION needs measured pressure or execution_limit{kind,evidence}.` }));
  process.exit(0);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
