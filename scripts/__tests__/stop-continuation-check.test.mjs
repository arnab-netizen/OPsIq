#!/usr/bin/env node
/** Proves the Stop-hook decision table. Run: node --test scripts/__tests__/stop-continuation-check.test.mjs */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { decide, resourceIntervention, MAX_UNCHANGED } from '../hooks/stop-continuation-check.mjs';

const ok = { disk_used_pct: 21, disk_free_gb: 55, mem_available_pct: 97 };

test('successful intermediate task with more work remaining -> continue', () => {
  assert.equal(decide({ state: { state: 'CONTINUE', actionable_work: ['next requirement'] }, resources: ok }).allow, false);
});
test('failed build/test recorded as actionable -> continue', () => {
  assert.equal(decide({ state: { state: 'CONTINUE', actionable_work: ['repair failing test'] }, resources: ok }).allow, false);
});
test('pending CI with independent work -> continue independent work', () => {
  assert.equal(decide({ state: { state: 'OWNER_BLOCKED', actionable_work: ['Gate 2 read-only preparation'], stopping_record: 'CI pending' }, resources: ok }).allow, false);
});
test('one blocked task with other actionable requirements -> continue', () => {
  assert.equal(decide({ state: { state: 'EXTERNAL_BLOCKED', actionable_work: ['other requirement'], stopping_record: 'x' }, resources: ok }).allow, false);
});
test('genuine owner-only dependency, no independent work, stopping record -> permit stop', () => {
  assert.equal(decide({ state: { state: 'OWNER_BLOCKED', actionable_work: [], stopping_record: 'merge approval at exact SHA' }, resources: ok }).allow, true);
});
test('owner-blocked without a stopping record -> still blocked', () => {
  assert.equal(decide({ state: { state: 'OWNER_BLOCKED', actionable_work: [] }, resources: ok }).allow, false);
});
test('mandatory resource intervention (measured) -> permit safe stop even with work remaining', () => {
  assert.equal(decide({ state: { state: 'CONTINUE', actionable_work: ['x'] }, resources: { ...ok, disk_used_pct: 86 } }).allow, true);
  assert.equal(decide({ state: { state: 'CONTINUE', actionable_work: ['x'] }, resources: { ...ok, mem_available_pct: 10 } }).allow, true);
  assert.equal(decide({ state: { state: 'CONTINUE', actionable_work: ['x'] }, resources: { ...ok, disk_free_gb: 4 } }).allow, true);
});
test('recorded RESOURCE_INTERVENTION -> permit stop', () => {
  assert.equal(decide({ state: { state: 'RESOURCE_INTERVENTION', actionable_work: ['x'] }, resources: ok }).allow, true);
});
test('all acceptance conditions satisfied -> permit completion; inconsistent COMPLETE is blocked', () => {
  assert.equal(decide({ state: { state: 'COMPLETE', actionable_work: [] }, resources: ok }).allow, true);
  assert.equal(decide({ state: { state: 'COMPLETE', actionable_work: ['left'] }, resources: ok }).allow, false);
});
test('missing or invalid record fails open (never traps a session)', () => {
  assert.equal(decide({ state: null, resources: ok }).allow, true);
  assert.equal(decide({ state: 'garbage', resources: ok }).allow, true);
});
test('loop bound: identical blocked state repeated -> permit stop', () => {
  const s = { state: 'CONTINUE', actionable_work: ['x'] };
  assert.equal(decide({ state: s, resources: ok, seenUnchanged: MAX_UNCHANGED }).allow, true);
  assert.equal(decide({ state: s, resources: ok, stopHookActive: true, seenUnchanged: 1 }).allow, true);
  assert.equal(decide({ state: s, resources: ok, stopHookActive: true, seenUnchanged: 0 }).allow, false);
});
test('unknown resource metrics do not trigger intervention', () => {
  assert.equal(resourceIntervention({ disk_used_pct: null, disk_free_gb: null, mem_available_pct: null }), null);
});
