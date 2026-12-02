import { test } from 'node:test';
import assert from 'node:assert/strict';
import { compact, fmtUsd, fmtPct, fmtSignedPct, fmtCount, fmtAge, hoursSince, num } from '../src/util/num.js';

test('compact', () => {
  assert.equal(compact(2107721.35), '2.11M');
  assert.equal(compact(1634839425), '1.63B');
  assert.equal(compact(324836.7), '325K');
  assert.equal(compact(8900), '8.9K');
  assert.equal(compact(0.002108045), '0.00211');
  assert.equal(compact(0.0000021456), '0.00000215');
  assert.equal(compact(12.345), '12.3');
});
test('formatters', () => {
  assert.equal(fmtUsd(-49387.95), '-$49.4K');
  assert.equal(fmtPct(64.6242), '64.6%');
  assert.equal(fmtSignedPct(3.21), '+3.2%');
  assert.equal(fmtCount(825209), '825,209');
  assert.equal(fmtAge(0.04), '2 minutes');
  assert.equal(fmtAge(5.43), '5.4 hours');
  assert.equal(fmtAge(72), '3 days');
  assert.equal(fmtUsd(null), 'n/a');
});
test('num and hoursSince', () => {
  assert.equal(num('1.5'), 1.5);
  assert.equal(num('x'), null);
  const now = Date.parse('2026-12-02T04:00:00Z');
  assert.equal(hoursSince('2026-12-02T01:00:00Z', now), 3);
  assert.equal(hoursSince(String(now / 1000 - 7200), now), 2);
});
