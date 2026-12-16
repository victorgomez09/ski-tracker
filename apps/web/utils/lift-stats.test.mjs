import assert from 'node:assert/strict';
import test from 'node:test';
import { getLiftStats } from './lift-stats.ts';

test('uses the lift type breakdown for the total, rather than raw records', () => {
  const stats = getLiftStats({
    chair_lift: { count: 6 },
    drag_lift: { count: 6 },
    magic_carpet: { count: 2 },
    rope_tow: { count: 1 },
  }, 20, []);
  assert.equal(stats.totalLifts, 15);
  assert.equal(Object.values(stats.liftTypeCounts).reduce((sum, count) => sum + count, 0), 15);
});

test('preserves a reported zero and falls back when the breakdown is unavailable', () => {
  assert.equal(getLiftStats({ chair_lift: { count: 0 } }, 5, []).totalLifts, 0);
  assert.equal(getLiftStats(undefined, 7, []).totalLifts, 7);
  assert.equal(getLiftStats(undefined, 0, [{ ID: '1' }, { ID: '2' }]).totalLifts, 2);
  assert.equal(getLiftStats(undefined, null, []).totalLifts, 0);
});

test('does not present an incomplete breakdown as a complete total', () => {
  const originalWarn = console.warn;
  const warnings = [];
  console.warn = (...args) => warnings.push(args);
  try {
    const stats = getLiftStats({ chair_lift: { count: 2 }, drag_lift: {} }, 8, []);
    assert.deepEqual(stats, { totalLifts: 8, liftTypeCounts: {} });
    assert.equal(warnings.length, 1);
  } finally {
    console.warn = originalWarn;
  }
});
