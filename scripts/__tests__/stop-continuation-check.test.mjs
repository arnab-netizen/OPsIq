#!/usr/bin/env node
/** Proves the Stop-hook decision table incl. evidence requirements. Run: node --test scripts/__tests__/stop-continuation-check.test.mjs */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { decide, resourceIntervention, validateBlockers, measureResources, MAX_UNCHANGED } from '../hooks/stop-continuation-check.mjs';

const ok = { disk_used_pct: 21, disk_free_gb: 55, mem_available_pct: 97 };
const blocker = { kind: 'OWNER', dependency: 'exact-SHA merge approval', authority_source: 'CLAUDE.md exact-SHA merge policy', evidence: { type: 'pr', ref: 'arnab-netizen/OPsIq#744@c57c3d6d' }, blocks: ['merge of #744'] };
const goodComplete = { state: 'COMPLETE', actionable_work: [], acceptance_evidence: [{ requirement: 'R-1', level: 'ACCEPTED', ref: 'ledger#x' }] };
const passChecks = { closureExitCode: 0, ledgerPendingCount: 0 };

test('successful intermediate task, more work remaining -> continue', () => assert.equal(decide({ state: { state: 'CONTINUE', actionable_work: ['next'] }, resources: ok }).allow, false));
test('failed build/test recorded as actionable -> continue', () => assert.equal(decide({ state: { state: 'CONTINUE', actionable_work: ['repair failing test'] }, resources: ok }).allow, false));
test('pending CI with independent work -> continue independent work', () => assert.equal(decide({ state: { state: 'EXTERNAL_BLOCKED', actionable_work: ['other'], blockers: [blocker] }, resources: ok }).allow, false));
test('one blocked task with other actionable requirements -> continue', () => assert.equal(decide({ state: { state: 'OWNER_BLOCKED', actionable_work: ['other requirement'], blockers: [blocker] }, resources: ok }).allow, false));
test('genuine owner-only dependency with structured evidence -> permit stop', () => assert.equal(decide({ state: { state: 'OWNER_BLOCKED', actionable_work: [], blockers: [blocker] }, resources: ok }).allow, true));
test('arbitrary string / unstructured blocker evidence is rejected', () => {
  assert.equal(decide({ state: { state: 'OWNER_BLOCKED', actionable_work: [], stopping_record: 'trust me' }, resources: ok }).allow, false);
  for (const bad of [{ ...blocker, kind: 'LAZY' }, { ...blocker, dependency: '' }, { ...blocker, authority_source: ' ' }, { ...blocker, evidence: { type: 'pr' } }, { ...blocker, blocks: [] }]) {
    assert.notEqual(validateBlockers([bad]), null);
    assert.equal(decide({ state: { state: 'EXTERNAL_BLOCKED', actionable_work: [], blockers: [bad] }, resources: ok }).allow, false);
  }
});
test('measured mandatory resource pressure -> safe stop even with work remaining', () => {
  assert.equal(decide({ state: { state: 'CONTINUE', actionable_work: ['x'] }, resources: { ...ok, disk_used_pct: 86 } }).allow, true);
  assert.equal(decide({ state: { state: 'CONTINUE', actionable_work: ['x'] }, resources: { ...ok, mem_available_pct: 10 } }).allow, true);
  assert.equal(decide({ state: { state: 'CONTINUE', actionable_work: ['x'] }, resources: { ...ok, disk_free_gb: 4 } }).allow, true);
});
test('RESOURCE_INTERVENTION claimed without pressure or documented limit is rejected; documented limit permits', () => {
  assert.equal(decide({ state: { state: 'RESOURCE_INTERVENTION', actionable_work: ['x'] }, resources: ok }).allow, false);
  assert.equal(decide({ state: { state: 'RESOURCE_INTERVENTION', actionable_work: ['x'], execution_limit: { kind: 'worker-termination', evidence: 'notice at 10:00Z' } }, resources: ok }).allow, true);
});
test('COMPLETE needs real acceptance evidence AND passing executed checks', () => {
  assert.equal(decide({ state: { state: 'COMPLETE', actionable_work: [] }, resources: ok, checks: passChecks }).allow, false);
  assert.equal(decide({ state: goodComplete, resources: ok, checks: { closureExitCode: 1, ledgerPendingCount: 0 } }).allow, false);
  assert.equal(decide({ state: goodComplete, resources: ok, checks: { closureExitCode: 0, ledgerPendingCount: 1 } }).allow, false);
  assert.equal(decide({ state: goodComplete, resources: ok, checks: {} }).allow, false);
  assert.equal(decide({ state: { ...goodComplete, acceptance_evidence: [{ requirement: 'R', level: 'LOCAL_PROVEN', ref: 'x' }] }, resources: ok, checks: passChecks }).allow, false);
  assert.equal(decide({ state: { ...goodComplete, actionable_work: ['left'] }, resources: ok, checks: passChecks }).allow, false);
  assert.equal(decide({ state: goodComplete, resources: ok, checks: passChecks }).allow, true);
});
test('missing/invalid state is an explicit control failure (blocked), never completion', () => {
  for (const st of [null, 'garbage', {}, { state: 'CONTINUE' }, { state: 'WEIRD', actionable_work: [] }]) {
    const v = decide({ state: st, resources: ok });
    assert.equal(v.allow, false);
    assert.match(v.why, /CONTROL FAILURE/);
  }
});
test('loop bound permits stop but is flagged as BLOCKED_EXECUTION_LIMIT, not completion', () => {
  const s = { state: 'CONTINUE', actionable_work: ['x'] };
  for (const v of [decide({ state: s, resources: ok, seenUnchanged: MAX_UNCHANGED }), decide({ state: s, resources: ok, stopHookActive: true, seenUnchanged: 1 })]) {
    assert.equal(v.allow, true); assert.equal(v.loopBound, true); assert.match(v.why, /BLOCKED_EXECUTION_LIMIT/);
  }
  assert.equal(decide({ state: s, resources: ok, stopHookActive: true, seenUnchanged: 0 }).allow, false);
  assert.equal(decide({ state: { state: 'BLOCKED_EXECUTION_LIMIT', actionable_work: ['x'] }, resources: ok }).allow, true);
});
test('unknown resource metrics do not trigger intervention; measurement reports its memory source', () => {
  assert.equal(resourceIntervention({ disk_used_pct: null, disk_free_gb: null, mem_available_pct: null }), null);
  const m = measureResources(process.cwd());
  assert.ok(m.mem_source !== undefined);
});
test('end-to-end script run: block, bounded loop records BLOCKED_EXECUTION_LIMIT in state, log written', () => {
  const root = mkdtempSync(join(tmpdir(), 'stophook-'));
  mkdirSync(join(root, '.claude'));
  writeFileSync(join(root, '.claude', 'active-state.json'), JSON.stringify({ stop_control: { state: 'CONTINUE', actionable_work: ['a'], next_action: 'do a' } }));
  const script = fileURLToPath(new URL('../hooks/stop-continuation-check.mjs', import.meta.url));
  const run = (input) => spawnSync('node', [script], { input: JSON.stringify(input), env: { ...process.env, CLAUDE_PROJECT_DIR: root }, encoding: 'utf8' });
  const sid = 'e2e-' + Date.now();
  const r1 = run({ session_id: sid, stop_hook_active: false });
  assert.equal(JSON.parse(r1.stdout).decision, 'block');
  const r2 = run({ session_id: sid, stop_hook_active: true });
  assert.equal(r2.stdout, '');
  const st = JSON.parse(readFileSync(join(root, '.claude', 'active-state.json'), 'utf8')).stop_control;
  // Actionable work remains: repetition is recorded but the state is NOT turned into a sticky limit.
  assert.equal(st.state, 'CONTINUE');
  assert.deepEqual(st.actionable_work, ['a']);
  assert.equal(st.loop_bound_record.kind, 'UNPRODUCTIVE_REPETITION');
  assert.equal(st.loop_bound_record.prior_state, 'CONTINUE');
  // New progress (changed next_action) blocks again — loop protection is not a permanent opt-out.
  const doc = JSON.parse(readFileSync(join(root, '.claude', 'active-state.json'), 'utf8'));
  doc.stop_control.next_action = 'do b'; writeFileSync(join(root, '.claude', 'active-state.json'), JSON.stringify(doc));
  assert.equal(JSON.parse(run({ session_id: sid, stop_hook_active: false }).stdout).decision, 'block');
  // Exhausted work (none recorded) still records the genuine limit.
  const root2 = mkdtempSync(join(tmpdir(), 'stophook-'));
  mkdirSync(join(root2, '.claude'));
  writeFileSync(join(root2, '.claude', 'active-state.json'), JSON.stringify({ stop_control: { state: 'CONTROL_UNKNOWN', actionable_work: [] } }));
  const run2 = (input) => spawnSync('node', [script], { input: JSON.stringify(input), env: { ...process.env, CLAUDE_PROJECT_DIR: root2 }, encoding: 'utf8' });
  const sid2 = 'e2e2-' + Date.now();
  run2({ session_id: sid2 }); run2({ session_id: sid2, stop_hook_active: true });
  assert.equal(JSON.parse(readFileSync(join(root2, '.claude', 'active-state.json'), 'utf8')).stop_control.state, 'BLOCKED_EXECUTION_LIMIT');
  const missing = mkdtempSync(join(tmpdir(), 'stophook-missing-'));
  const r3 = spawnSync('node', [script], { input: JSON.stringify({ session_id: 'm-' + Date.now() }), env: { ...process.env, CLAUDE_PROJECT_DIR: missing }, encoding: 'utf8' });
  assert.equal(JSON.parse(r3.stdout).decision, 'block');
  assert.match(JSON.parse(r3.stdout).reason, /CONTROL FAILURE/);
});
