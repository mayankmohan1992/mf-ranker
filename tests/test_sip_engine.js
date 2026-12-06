/* Node tests for web/sip-engine.js — run: node tests/test_sip_engine.js */
const assert = require('assert');
const E = require('../web/sip-engine.js');

function weekly(start, end, nav = 10) {
  const dates = [], navs = [];
  let d = new Date(start + 'T00:00:00Z');
  const stop = new Date(end + 'T00:00:00Z');
  let i = 0;
  while (d <= stop) {
    dates.push(d.toISOString().slice(0, 10));
    navs.push(typeof nav === 'function' ? nav(i) : nav);
    d = new Date(d.getTime() + 7 * 86400000);
    i++;
  }
  return { dates, navs };
}

const series = weekly('2024-01-01', '2025-12-31', 10);
const base = {
  dates: series.dates, navs: series.navs,
  start: '2024-01-01', end: '2025-12-31',
  monthly: 1000, day: 1, frequency: 1, stepUpPct: 0, lumpsum: 0,
};

const m = E.simulate(base);
assert.strictEqual(m.n, 24, '24 monthly instalments over two years');
assert.strictEqual(Math.round(m.invested), 24000);
assert.strictEqual(Math.round(m.value), 24000);
assert.ok(Math.abs(m.xirr) < 0.001, 'constant NAV gives 0% XIRR');

const q = E.simulate({ ...base, frequency: 3 });
assert.strictEqual(q.n, 8, 'quarterly schedule has 8 instalments');

const twice = E.simulate({ ...base, frequency: 0, day: 1, day2: 15 });
assert.strictEqual(twice.n, 48, 'twice-monthly schedule has 48 instalments in two years');
assert.strictEqual(Math.round(twice.invested), 48000);

const step = E.simulate({ ...base, stepUpPct: 10 });
assert.ok(step.invested > m.invested, 'step-up increases invested');
assert.ok(step.n === 24);

const lump = E.simulate({ ...base, lumpsum: 10000 });
assert.strictEqual(Math.round(lump.invested), 34000);
assert.strictEqual(Math.round(lump.value), 34000);

const req = E.goalSeek(base, 24000);
assert.ok(Math.abs(req - 1000) < 1, 'goal seek recovers the monthly amount');

const r = E.xirr([[0, -1000], [365, 1100]]);
assert.ok(r !== null && Math.abs(r * 100 - 10) < 0.2, 'XIRR of 1000 -> 1100 in 1y is ~10%');

const fallback = E.simulate({ ...base, start: '2023-01-01' });
assert.ok(fallback && fallback.n > 0, 'start before the series buys when NAVs begin');

console.log('OK: SIP engine — monthly, twice-monthly, quarterly, step-up, lumpsum, goal seek, XIRR, late start');
