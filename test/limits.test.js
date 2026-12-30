import test from 'node:test';
import assert from 'node:assert/strict';
import { LimitMonitor, percentage, resolveWindowPolicy, validateSavedMonitor } from '#app/limits.js';
import { validateConfig } from '#app/config.js';

const now = 1000000, reset = 5000;
const window = (usedPercent, resetsAt = reset, windowDurationMins = 300) => ({ usedPercent, resetsAt, windowDurationMins });
const payload = (primary = 0, secondary = 0, resetsAt = reset) => ({ rateLimits: { limitId: 'codex', primary: window(primary, resetsAt), secondary: window(secondary, resetsAt + 10000, 10080) } });
const make = (config = {}) => new LimitMonitor(validateConfig(config));

test('displayed percentages preserve the side of a rounded boundary', () => {
  for (const [used, expected] of [
    [0, '100%'], [100, '0%'], [0.5259, '99.4741%'], [89.8, '10.2%'],
    [89.9999999999, '>10%'], [90.0000000001, '<10%'],
    [99.9999999999, '>0%'], [0.0000000001, '<100%'],
  ]) assert.equal(percentage(100 - used, used), expected);
  assert.equal(percentage(20), '20%');
});

test('only documented window fields can reach the monitor or a saved reading', () => {
  const clean = payload(98, 12);
  for (const key of [null, 14, {}, 'other/secondary']) {
    const data = payload(98, 12);
    for (const w of [data.rateLimits.primary, data.rateLimits.secondary]) {
      Object.assign(w, { key, invalid: true, at: 0, remaining: 100, severity: 'warning',
        profiled: true, metadata: { private: 'do not persist' } });
    }
    const monitor = make();
    const result = monitor.ingest(data, now, true);
    assert.deepEqual(result, make().ingest(clean, now, true));
    assert.deepEqual(result.windows.map(w => w.key), ['codex/primary', 'codex/secondary']);
    assert.equal(result.canStart, false);
    assert.doesNotMatch(JSON.stringify([...monitor.buckets]), /metadata|private/);
  }
});

test('a known denial survives missing data in the same or another watched pool', () => {
  for (const reason of [{ spendControlReached: true }, { rateLimitReachedType: 'primary' }]) {
    for (const codex of [reason, { ...reason, primary: window(10) }]) {
      const data = { rateLimitsByLimitId: { codex, other: {} } };
      const monitor = make();
      const r = monitor.ingest(data, now, true);
      assert.equal(r.health, 'unknown');
      assert.equal(r.blocked, true);
      assert.equal(r.canStart, false);
      const recovered = monitor.ingest(payload(), now + 1, true);
      assert.ok(!recovered.blocked && recovered.canStart);
    }
    const excluded = { rateLimitsByLimitId: { other: reason, codex: { primary: window(10) } } };
    assert.equal(make({ limitIds: ['codex'] }).ingest(excluded, now, true).canStart, true);
  }
});

test('inclusive warning/handoff, duplicates deduplicated, escalation delivered', () => {
  const m = make();
  assert.equal(m.ingest(payload(84), now, true).actions.length, 0);
  assert.equal(m.ingest(payload(85), now).actions[0].severity, 'warning');
  assert.equal(m.ingest(payload(85), now).actions.length, 0);
  assert.equal(m.ingest(payload(95), now).actions[0].severity, 'handoff');
  assert.equal(m.ingest(payload(95), now).actions.length, 0);
});
test('fractional thresholds remain inclusive for reported use and individual allowances', () => {
  for (const [mode, warningRemaining, handoffRemaining] of [['finish', 20, 10.2], ['pause', 10.2, 5]]) {
    const config = { mode, warningRemaining, handoffRemaining };
    for (const [usedPercent, remainingPercent, canStart] of [[89.79, 10.21, true], [89.8, 10.2, false], [89.81, 10.19, false]]) {
      for (const rateLimits of [{ primary: window(usedPercent) }, { individualLimit: { remainingPercent, resetsAt: reset } }]) {
        assert.equal(make(config).ingest({ rateLimits }, now, true).canStart, canStart);
      }
    }
  }
  const warning = make({ warningRemaining: 10.2, handoffRemaining: 5 }).ingest(payload(89.8), now, true);
  assert.equal(warning.actions[0].severity, 'warning');
});
test('multiple windows and buckets: restrictive relevant window wins; legacy is ignored', () => {
  const m = make({ limitIds: ['codex', 'special'] });
  const r = m.ingest({ ...payload(100), rateLimitsByLimitId: { codex: { primary: window(5), secondary: window(97, reset, 10080) }, special: { primary: window(86) } } }, now, true);
  assert.equal(r.windows.length, 3); assert.equal(r.canStart, false);
  assert.deepEqual(r.actions.map(a => a.key), ['codex/secondary', 'special/primary']);
});
test('read reset expiry never implies renewed quota; confirmed reset rearms warnings', () => {
  const m = make(); m.ingest(payload(95), now, true);
  assert.equal(m.evaluate(reset * 1000).canStart, false);
  const r = m.ingest(payload(85, 0, reset + 20000), reset * 1000, true);
  assert.equal(r.actions[0].severity, 'warning'); assert.equal(r.health, 'fresh');
});
test('sparse metadata does not refresh window TTL or clear spend block', () => {
  const m = make(); m.ingest({ rateLimits: { ...payload(10).rateLimits, spendControlReached: true } }, now, true);
  assert.equal(m.ingest({ rateLimits: { limitId: 'codex', primary: null, spendControlReached: null } }, now + 1000).health, 'blocked');
  assert.equal(m.evaluate(now + 181000).health, 'unknown');
});
test('partial primary event does not freshen old secondary', () => {
  const m = make(); m.ingest(payload(10, 10), now, true);
  const r = m.ingest({ rateLimits: { limitId: 'codex', primary: window(11) } }, now + 181000);
  assert.equal(r.health, 'unknown'); assert.equal(r.windows.length, 1);
});
test('unknown, malformed and missing known windows fail closed', () => {
  const m = make(); assert.equal(m.ingest({}, now, true).canStart, false);
  assert.equal(m.ingest(payload(NaN), now, true).canStart, false);
  m.ingest(payload(0, 0), now, true);
  assert.equal(m.ingest({ rateLimits: { limitId: 'codex', primary: window(0), secondary: null } }, now, true).canStart, false);
});
test('a healthy pool cannot mask malformed pools or falsy window data', () => {
  const codex = payload().rateLimits;
  for (const other of [null, 0, 'unavailable', [], { primary: window(0), secondary: false },
    { primary: '', secondary: window(0) }, { primary: window(0), individualLimit: 0 }]) {
    const data = { rateLimitsByLimitId: { codex, other } };
    const result = make().ingest(data, now, true);
    assert.equal(result.health, 'unknown');
    assert.equal(result.canStart, false);
    assert.equal(make({ limitIds: ['codex'] }).ingest(data, now, true).canStart, true);
  }
  const sparse = { rateLimits: { primary: window(0), secondary: null, individualLimit: null } };
  assert.equal(make().ingest(sparse, now, true).canStart, true);
});
test('malformed first readings hold the current check without creating permanent windows', () => {
  const clean = { rateLimits: { primary: window(5) } };
  for (const bad of [{ secondary: false }, { individualLimit: 0 }, { secondary: { usedPercent: null } }]) {
    for (const overlap of [true, false]) {
      const m = make(), updates = new Map();
      assert.equal(m.ingest(clean, now, true).canStart, true);
      const held = m.ingest({ rateLimits: { ...clean.rateLimits, ...bad } }, now + 1, !overlap, updates);
      assert.equal(held.canStart, false);
      if (overlap) assert.equal(m.ingest(clean, now + 2, true, updates).canStart, false);
      const saved = JSON.parse(JSON.stringify(m.saved()));
      validateSavedMonitor(saved);
      const restored = new LimitMonitor(validateConfig(), saved);
      assert.equal(restored.ingest(clean, now + 3, true).canStart, true);
      assert.equal(m.ingest(clean, now + 3, true).canStart, true);
    }
  }
});
test('a valid overlapping reply confirms the window exists even when its reading cannot be used', () => {
  const m = make(), updates = new Map();
  const primary = { rateLimits: { primary: window(5) } };
  assert.equal(m.ingest(primary, now, true).canStart, true);
  m.ingest({ rateLimits: { secondary: false } }, now + 1, false, updates);
  assert.equal(m.ingest(payload(5, 99), now + 2, true, updates).canStart, false);
  const restored = new LimitMonitor(validateConfig(), JSON.parse(JSON.stringify(m.saved())));
  assert.equal(restored.ingest(primary, now + 3, true).canStart, false);
  assert.equal(m.ingest(primary, now + 3, true).canStart, false);
  assert.equal(restored.ingest(payload(5, 5), now + 4, true).canStart, true);
});
test('a malformed reading cannot retire a previously metered window', () => {
  const m = make();
  m.ingest(payload(5, 95), now, true);
  m.ingest({ rateLimits: { primary: window(5), secondary: false } }, now + 1, true);
  const restored = new LimitMonitor(validateConfig(), m.saved());
  assert.equal(restored.ingest({ rateLimits: { primary: window(5) } }, now + 2, true).canStart, false);
  assert.equal(restored.ingest(payload(5, 5, reset + 3600), now + 3, true).canStart, true);
});
test('a malformed pool update blocks an overlapping read until a clean full read', () => {
  const m = make(), updates = new Map();
  m.ingest(payload(), now, true);
  const bad = { rateLimitsByLimitId: { codex: null } };
  assert.equal(m.ingest(bad, now + 1, false, updates).canStart, false);
  assert.equal(m.ingest(payload(), now + 2, true, updates).canStart, false);
  assert.equal(m.ingest(payload(), now + 3, true).canStart, true);
});
test('malformed pool IDs block a turn without saving unusable quota keys', () => {
  for (const id of ['', ' ', 'broken\nname', 'broken\rname', 'a\u2028b', 'a\u2029b']) {
    const m = make();
    const data = { rateLimitsByLimitId: { codex: payload().rateLimits, [id]: { primary: window(95) } } };
    const held = m.ingest(data, now, true);
    assert.equal(held.health, 'unknown');
    assert.equal(held.canStart, false);
    assert.deepEqual(held.actions.map(a => a.key), ['data']);
    const saved = JSON.parse(JSON.stringify(m.saved()));
    validateSavedMonitor(saved);
    assert.deepEqual(saved.expected, { 'codex/primary': true, 'codex/secondary': true });
    assert.deepEqual(saved.sent, {});
    const resumed = new LimitMonitor(validateConfig(), saved);
    assert.equal(resumed.ingest({ rateLimits: { primary: window(5) } }, now + 1, true).canStart, false);
    assert.equal(resumed.ingest(payload(), now + 2, true).canStart, true);
  }
  assert.throws(() => validateSavedMonitor({ expected: { '/primary': true } }), /Invalid saved quota windows/);
});
test('a malformed pool report survives sparse updates and an overlapping reply, then clears on a clean read', () => {
  for (const invalid of [
    { rateLimitsByLimitId: { '': { primary: window(5) } } },
    ...['', 'a\nb', false, 1, {}].map(limitId => ({ rateLimits: { limitId, primary: window(5) } })),
    ...[false, 'oops', [], [payload().rateLimits]].map(rateLimitsByLimitId => ({ ...payload(), rateLimitsByLimitId })),
  ]) {
    const m = make({ limitIds: ['codex'] }), updates = new Map();
    assert.equal(m.ingest(payload(), now, true).canStart, true);
    assert.equal(m.ingest(invalid, now + 1, false, updates).canStart, false);
    assert.equal(m.ingest({ rateLimits: { primary: window(5) } }, now + 2, false, updates).canStart, false);
    assert.equal(m.ingest(payload(), now + 3, true, updates).canStart, false);
    validateSavedMonitor(m.saved());
    assert.equal(m.ingest(payload(), now + 4, true).canStart, true);
  }
});
test('empty pool maps and null legacy IDs still use Codex, and named pools preserve their exact IDs', () => {
  for (const rateLimitsByLimitId of [null, {}, undefined]) {
    const m = make();
    const result = m.ingest({ rateLimitsByLimitId, rateLimits: { limitId: null, primary: window(5) } }, now, true);
    assert.equal(result.canStart, true);
    assert.equal(result.windows[0].key, 'codex/primary');
  }
  const id = 'provider/gpt-5.3-codex-spark';
  const m = make();
  assert.equal(m.ingest({ rateLimitsByLimitId: { [id]: { primary: window(5) } } }, now, true).canStart, true);
  assert.equal(m.ingest({ rateLimits: { limitId: id, primary: window(95) } }, now + 1).canStart, false);
  validateSavedMonitor(m.saved());
  assert.deepEqual(m.saved().expected, { [id + '/primary']: true });
});
test('duplicate missing data warnings suppressed until recovery and another outage', () => {
  const m = make(); assert.equal(m.evaluate(now).actions.length, 1); assert.equal(m.evaluate(now + 1).actions.length, 0);
  m.ingest(payload(), now, true); assert.equal(m.evaluate(now + 181000).actions.length, 1);
});
test('reordered events cannot decrease use within an epoch or revert a reset', () => {
  const m = make(); m.ingest(payload(95), now, true);
  assert.equal(m.ingest(payload(10), now + 10).windows[0].remaining, 5);
  m.ingest(payload(5, 0, reset + 20000), now + 20);
  assert.equal(m.ingest(payload(99), now + 30).windows[0].remaining, 95);
});
test('recovery hysteresis and persisted dedup', () => {
  const m = make(); m.ingest(payload(85), now, true);
  const n = new LimitMonitor(validateConfig(), m.saved());
  assert.equal(n.ingest(payload(86), now + 1, true).actions.length, 0);
  n.ingest(payload(82), now + 2, true);
  assert.equal(n.ingest(payload(85), now + 3, true).actions.length, 1);
});
test('missing reset time displayed as unknown, zero actual usage is valid', () => {
  const m = make(); const r = m.ingest({ rateLimits: { primary: window(0, null), limitId: 'codex' } }, now, true);
  assert.equal(r.canStart, true); assert.equal(r.windows[0].remaining, 100);
});
test('configuration rejects typos, inverted thresholds and excessive polling', () => {
  for (const input of [{ warningRemaining: 10, handoffRemaining: 20 }, { pollSeconds: 1 }, { mode: 'auto' }, { autoResume: true }, { limitIds: [] }, { handoffRemaining: NaN }, { sandbox: 'danger-full-access' }]) assert.throws(() => validateConfig(input));
});
test('invalid configuration roots, inherited keys and overflowing timers are rejected', () => {
  for (const input of [null, [], false, '', 5, { constructor: true }, { toString: true },
    { limitIds: [' codex '] }, { pollSeconds: 2147484, staleSeconds: 4294968 }]) {
    assert.throws(() => validateConfig(input), /configuration|limitIds|pollSeconds/);
  }
});

test('pause mode blocks new turns at warning and rearms after even a small recovery', () => {
  const m = make({ mode: 'pause' });
  assert.equal(m.ingest(payload(84), now, true).canStart, true);
  const blocked = m.ingest(payload(85), now + 1);
  assert.equal(blocked.canStart, false);
  assert.deepEqual(blocked.actions.map(a => a.severity), ['handoff']);
  const resumed = new LimitMonitor(validateConfig({ mode: 'pause' }), m.saved());
  assert.equal(resumed.ingest(payload(85), now + 2, true).canStart, false);
  assert.equal(resumed.ingest(payload(84), now + 3, true).canStart, true);
  assert.deepEqual(resumed.ingest(payload(85), now + 4).actions.map(a => a.severity), ['handoff']);
});

test('malformed reset timestamps and backwards clocks cannot make a reading usable', () => {
  for (const stamp of [String(reset), {}, Date.parse('2026-12-26T14:00:00Z'), 1e15, Infinity]) {
    assert.equal(make().ingest(payload(5, 5, stamp), now, true).canStart, false);
  }
  const m = make();
  m.ingest(payload(), now, true);
  assert.equal(m.evaluate(now - 1).canStart, false);
  assert.equal(m.ingest(payload(), now - 1, true).canStart, true);
});

test('pool IDs are independent of built-in property names', () => {
  for (const id of ['constructor', '__proto__', 'toString']) {
    const m = make({ limitIds: [id] });
    assert.equal(m.evaluate(now).canStart, false);
    assert.equal(m.ingest({ rateLimitsByLimitId: { [id]: { primary: window(5) } } }, now, true).canStart, true);
    assert.equal(m.ingest({ rateLimits: { limitId: id, primary: window(95) } }, now + 1).canStart, false);
  }
});

test('a malformed update cannot erase high usage from the same pending read', () => {
  for (const invalid of [window(50, String(reset)), window(-1)]) {
    const m = make(), updates = new Map();
    m.ingest(payload(99), now, false, updates);
    const bad = m.ingest({ rateLimits: { primary: invalid } }, now + 1, false, updates);
    assert.equal(bad.health, 'unknown');
    m.ingest(payload(5), now + 2, false, updates);
    const decision = m.ingest(payload(5), now + 3, true, updates);
    assert.equal(decision.canStart, false);
    assert.equal(decision.windows[0].remaining, 1);
    assert.equal(m.ingest(payload(5, 0, reset + 3600), now + 4).canStart, true);
  }
});
test('default monitors all buckets including member spend window', () => {
  const m = make();
  const r = m.ingest({ rateLimitsByLimitId: { codex: { primary: window(5) }, special: { primary: window(10), individualLimit: { remainingPercent: 5, resetsAt: reset, limit: '100', used: '95' } } } }, now, true);
  assert.equal(r.canStart, false); assert.equal(r.actions[0].key, 'special/individual');
  assert.equal(r.actions[0].severity, 'handoff');
});

const uncapped = { individualLimit: { limit: 'unlimited', used: '4', remainingPercent: 100, resetsAt: reset } };
const capped = { individualLimit: { limit: '100', used: '96', remainingPercent: 4, resetsAt: reset } };

test('an unlimited spend cap adds no percentage, deadline, warning or expected window', () => {
  const m = make({ warningRemaining: 100 });
  const rateLimits = { ...uncapped, primary: window(5, reset + 3600) };
  const result = m.ingest({ rateLimits }, reset * 1000 - 1, true);
  assert.deepEqual(result.windows.map(w => w.key), ['codex/primary']);
  assert.deepEqual(result.actions.map(w => w.key), ['codex/primary']);
  assert.deepEqual(m.saved().expected, { 'codex/primary': true });
  assert.equal(m.evaluate(reset * 1000).canStart, true);
  assert.equal(m.ingest({ rateLimits: { primary: rateLimits.primary } }, reset * 1000, true).canStart, true);
});

test('an uncapped pool neither supplies quota nor blocks a healthy metered pool', () => {
  const codex = { primary: window(5) };
  const data = { rateLimitsByLimitId: { codex, other: uncapped } };
  const m = make(), updates = new Map();
  assert.equal(m.ingest(data, now, true).canStart, true);
  m.ingest({ rateLimits: { limitId: 'other', ...uncapped } }, now + 1, false, updates);
  assert.equal(m.ingest({ rateLimits: codex }, now + 2, true, updates).canStart, true);
  const only = make({ limitIds: ['other'] }).ingest(data, now, true);
  assert.equal(only.health, 'unknown');
  assert.deepEqual(only.windows, []);
  assert.equal(only.canStart, false);
  for (const block of [{ spendControlReached: true }, { rateLimitReachedType: 'rate_limit_reached' }]) {
    const result = make().ingest({ rateLimitsByLimitId: { codex, other: { ...uncapped, ...block } } }, now, true);
    assert.equal(result.health, 'blocked');
  }
  m.ingest({ rateLimitsByLimitId: { codex: { ...codex, ...capped }, other: capped } }, now + 3, true);
  assert.equal(m.ingest(data, now + 4, true).canStart, false, 'the other pool cannot remove the Codex allowance');
  assert.equal(m.saved().expected['codex/individual'], true);
});

test('only an explicit full uncapped reading retires the saved allowance for that pool', () => {
  const m = make();
  m.ingest({ rateLimits: { primary: window(10), ...capped } }, now, true);
  const resumed = new LimitMonitor(validateConfig(), m.saved());
  const healthy = { primary: window(10) };
  assert.equal(resumed.ingest({ rateLimits: healthy }, now + 1, true).canStart, false);
  assert.equal(resumed.ingest({ rateLimits: uncapped }, now + 2).canStart, false);
  assert.equal(resumed.ingest({ rateLimits: { ...uncapped, ...healthy } }, now + 3, true).canStart, true);
  assert.equal(resumed.saved().sent['codex/individual'], undefined);
  assert.equal(resumed.saved().expected['codex/individual'], undefined);
  assert.equal(m.saved().expected['codex/individual'], true);
  assert.equal(resumed.ingest({ rateLimits: uncapped }, now + 4, true).canStart, false, 'primary is still expected');
  assert.equal(resumed.ingest({ rateLimits: healthy }, now + 5, true).canStart, true);
  assert.equal(resumed.ingest({ rateLimits: capped }, now + 6).actions[0].severity, 'handoff');
});

test('uncapped updates and overlapping replies never erase a real spend limit', () => {
  const later = { individualLimit: { ...uncapped.individualLimit, resetsAt: reset + 3600 } };
  for (const [event, reply] of [[later, capped], [capped, later]]) {
    const m = make(), updates = new Map();
    m.ingest({ rateLimits: { primary: window(10), ...capped } }, now, true);
    assert.equal(m.ingest({ rateLimits: event }, now + 1, false, updates).canStart, false);
    const result = m.ingest({ rateLimits: { primary: window(10), ...reply } }, now + 2, true, updates);
    assert.equal(result.canStart, false);
    assert.equal(result.windows.find(w => w.key === 'codex/individual').remaining, 4);
    assert.equal(m.saved().expected['codex/individual'], true);
  }
});

test('missing known bucket/window remains unknown after process restart', () => {
  const m = make(); m.ingest(payload(0, 0), now, true);
  const n = new LimitMonitor(validateConfig(), m.saved());
  assert.equal(n.ingest({ rateLimits: { limitId: 'codex', primary: window(0) } }, now + 1, true).canStart, false);
  assert.equal(n.ingest({}, now + 2, true).canStart, false);
});

test('a partial update after a bucket disappears cannot clear a missing weekly window', () => {
  const m = make();
  m.ingest(payload(0, 100), now, true);
  assert.equal(m.ingest({}, now + 1, true).canStart, false);
  const partial = m.ingest({ rateLimits: { primary: window(10) } }, now + 2);
  assert.equal(partial.canStart, false);
  assert.equal(partial.health, 'unknown');
  assert.equal(m.ingest(payload(10, 0), now + 3, true).canStart, true);
});

test('overlapping readings keep the highest use in the same period and the event timestamp', () => {
  for (const [eventUse, readUse] of [[99, 5], [5, 99]]) {
    const m = make(), updates = new Map();
    m.ingest({ rateLimits: { primary: window(eventUse) } }, now, false, updates);
    const result = m.ingest(payload(readUse, 20), now + 10, true, updates);
    assert.equal(result.canStart, false);
    assert.deepEqual(result.windows.map(w => [w.remaining, w.at]), [[1, now], [80, now + 10]]);
  }
});

test('a corrected reset keeps critical events separate from preflight and preserves their age', () => {
  for (const slot of ['primary', 'secondary', 'individualLimit']) {
    const data = (usedPercent, resetsAt) => ({ rateLimits: { [slot]: slot === 'individualLimit'
      ? { remainingPercent: 100 - usedPercent, resetsAt } : { usedPercent, resetsAt } } });
    const critical = data(95, reset), sparse = data(89);
    for (const events of [[critical], [sparse, critical], [critical, sparse], [critical, data(88, reset)]]) {
      for (const reply of [data(89, reset), sparse, {}, data(89, reset - 1), data(89, reset + 1)]) {
        const m = make(), updates = new Map();
        m.ingest(data(89, reset + 1), now, true);
        for (const event of events) m.ingest(event, now + 1, false, updates);
        const result = m.ingest(reply, now + 2, true, updates);
        const date = reply.rateLimits?.[slot].resetsAt;
        if (date === reset + 1) assert.equal(result.canStart, true);
        else {
          assert.equal(result.canStart, false);
          if (!reply.rateLimits || date < reset) assert.equal(result.health, 'unknown');
          else {
            assert.equal(result.windows[0].remaining, 5);
            assert.equal(result.windows[0].at, now + 1);
            assert.equal(m.evaluate(now + 180002).health, 'unknown');
          }
        }
        assert.equal(m.ingest(data(4, reset + 2), now + 180003, true).canStart, true);
      }
    }
  }
});

test('a delayed reading cannot override a newer reset confirmed during the same poll', () => {
  for (const uses of [[95, 2], [2, 95]]) {
    const m = make(), updates = new Map();
    m.ingest(payload(89, 0, reset + 1), now, true);
    for (const used of uses) m.ingest(payload(used, 0, used === 95 ? reset : reset + 2), now + 1, false, updates);
    const result = m.ingest(payload(95), now + 2, true, updates);
    assert.equal(result.canStart, true);
    assert.equal(result.windows[0].remaining, 98);
  }
});

test('a sparse update cannot use a preflight reset to discard a critical overlapping reading', () => {
  for (const [preflightReset, eventUse, readUse] of [[reset + 3000, 20, 99], [reset - 3000, 99, 20]]) {
    const m = make(), updates = new Map();
    m.ingest(payload(20, 0, preflightReset), now, true);
    m.ingest({ rateLimits: { primary: { usedPercent: eventUse } } }, now + 1, false, updates);
    const result = m.ingest(payload(readUse), now + 2, true, updates);
    assert.equal(result.canStart, false);
    assert.equal(result.windows[0].remaining, 1);
    assert.equal(result.windows[0].resetsAt, reset);
    assert.equal(result.windows[0].at, now + 1);
  }
});

test('a later reset drops the preflight peak without dropping undated events during the read', () => {
  for (const slot of ['primary', 'secondary', 'individual']) {
    const data = (usedPercent, resetsAt, windowDurationMins) => ({ rateLimits: slot === 'individual'
      ? { individualLimit: { remainingPercent: 100 - usedPercent, resetsAt } }
      : { [slot]: { usedPercent, resetsAt, windowDurationMins } } });
    for (const [old, samples, expected] of [[96, [3, 5], 5], [96, [91, 4], 91], [4, [5, 98], 98]]) {
      for (const datedUpdate of [false, true]) {
        const m = make(), updates = new Map();
        m.ingest(data(old, reset, 300), now, true);
        m.ingest(data(samples[0], null, 600), now + 1, false, updates);
        m.ingest(data(samples[1]), now + 2, false, updates);
        if (datedUpdate) m.ingest(data(2, reset + 1), now + 3, false, updates);
        const result = m.ingest(data(4, reset + 1, 1200), now + 4, true, updates);
        assert.equal(result.windows[0].usedPercent, expected);
        assert.equal(result.windows[0].resetsAt, reset + 1);
        assert.equal(result.windows[0].at, now + (datedUpdate ? 3 : 2));
        if (slot !== 'individual') assert.equal(result.windows[0].windowDurationMins, 600);
        assert.equal(result.canStart, expected < 95);
      }
    }
  }
});

test('an inherited reset needs a later confirmed period before discarding the old peak', () => {
  for (const reply of [null, window(4, null), window(4, reset), window(4, reset - 1), window(4, NaN)]) {
    const m = make(), updates = new Map();
    m.ingest({ rateLimits: { primary: window(96) } }, now, true);
    m.ingest({ rateLimits: { primary: { usedPercent: 3 } } }, now + 1, false, updates);
    const result = m.ingest({ rateLimits: { primary: reply } }, now + 2, true, updates);
    assert.equal(result.canStart, false);
  }
});

test('an expired reset cannot date a later usage-only event during a pending read', () => {
  const expires = now / 1000 + 1;
  for (const slot of ['primary', 'secondary']) {
    const data = reading => ({ rateLimits: { [slot]: reading } });
    for (const [old, recent, reply, expected] of [[5, 99, 5, 99], [99, 5, 5, 5], [99, 5, 95, 95]]) {
      const m = make(), updates = new Map();
      m.ingest(data(window(old, expires)), now, false, updates);
      const pending = m.ingest(data({ usedPercent: recent }), now + 1000, false, updates);
      assert.equal(pending.health, 'unknown', 'the event alone cannot establish a reset');
      const result = m.ingest(data(window(reply)), now + 1001, true, updates);
      assert.equal(result.windows[0].usedPercent, expected);
      assert.equal(result.windows[0].at, now + 1000);
      assert.equal(result.windows[0].resetsAt, reset);
      assert.equal(result.canStart, expected < 95);
    }
  }
});

test('a malformed timestamp or usage value cannot confirm an expired period', () => {
  const end = now / 1000;
  const data = primary => ({ rateLimits: { primary } });
  for (const bad of [window(null, reset), window(110, reset), window(1, 1e15), window(1, -1e15)]) {
    const m = make(), updates = new Map();
    m.ingest(data(window(99, end)), now - 1, true);
    assert.equal(m.ingest(data({ usedPercent: 1 }), now, false, updates).canStart, false);
    const invalid = m.ingest(data(bad), now + 1, false, updates);
    assert.match(invalid.issues.join(' '), /invalid/);
    assert.equal(m.ingest(data({ usedPercent: 2 }), now + 2, false, updates).canStart, false);
    assert.equal(m.ingest({}, now + 3, true, updates).canStart, false);
    assert.equal(m.ingest(data(window(3, reset)), now + 4, true).canStart, true);
  }
});

test('an unusable overlapping reply still preserves evidence of high usage in that period', () => {
  const m = make(), updates = new Map();
  m.ingest({ rateLimits: { primary: false } }, now, false, updates);
  assert.equal(m.ingest(payload(99), now + 1, true, updates).health, 'unknown');
  const later = m.ingest(payload(2), now + 2);
  assert.equal(later.canStart, false);
  assert.equal(later.windows[0].remaining, 1);
  assert.equal(m.ingest(payload(2, 0, reset + 3600), now + 3).canStart, true);
});

test('a dated update and a following reply retain undated usage received after expiry', () => {
  for (const overlap of [false, true]) {
    for (const slot of ['primary', 'secondary', 'individualLimit']) {
      const m = make(), updates = overlap ? new Map() : undefined;
      const data = (usedPercent, resetsAt) => ({ rateLimits: { [slot]: slot === 'individualLimit'
        ? { remainingPercent: 100 - usedPercent, resetsAt } : { usedPercent, resetsAt, windowDurationMins: 300 } } });
      const expires = now / 1000 + 1;
      m.ingest(data(5, expires), now, false, updates);
      m.ingest(data(99), now + 1001, false, updates);
      m.ingest(data(5, expires), now + 1002, false, updates);
      const fresh = m.ingest(data(5, reset), now + 1003, false, updates);
      assert.equal(fresh.windows[0].remaining, 1);
      assert.equal(fresh.canStart, false);
      if (overlap) assert.equal(m.ingest(data(5, reset), now + 1004, true, updates).canStart, false);
      assert.equal(m.ingest(data(5, reset), now + 1005, true).canStart, true, 'a later clean read can confirm recovery');
    }
  }
});

test('an undated reply after expiry waits for a new period without losing usage', () => {
  const reading = (usedPercent, resetsAt) => ({ rateLimits: { primary: { usedPercent, resetsAt } } });
  for (const [old, recent] of [[5, 95], [95, 5]]) {
    const monitor = make(), updates = new Map();
    monitor.ingest(reading(old, now / 1000 + 1), now, false, updates);
    const waiting = monitor.ingest(reading(recent), now + 1001, true, updates);
    assert.equal(waiting.health, 'unknown');
    assert.equal(waiting.canStart, false);
    const current = monitor.ingest(reading(2, reset), now + 1002);
    assert.equal(current.windows[0].usedPercent, recent);
    assert.equal(current.canStart, recent < 95);
  }
});

test('a delayed reset cannot consume undated usage observed at or after its expiry', () => {
  const at = Date.parse('2026-12-28T10:00:00Z'), end = at / 1000;
  const data = (usedPercent, resetsAt) => ({ rateLimits: { primary: { usedPercent, resetsAt } } });
  const current = data(5, end + 17999);
  for (const known of [true, false]) {
    for (const [old, recent, offset, expected] of [[5, 99, -1, 99], [99, 5, -1, 5], [5, 99, 0, 99], [5, 99, 1, 5]]) {
      const m = make(), updates = new Map();
      if (known) m.ingest(data(old, end - 18001), at, false, updates);
      m.ingest(data(recent), at, false, updates);
      const late = m.ingest(data(old, end + offset), at + 1001, false, updates);
      assert.equal(late.health, 'unknown');
      const result = m.ingest(current, at + 1002, true, updates);
      assert.equal(result.windows[0].usedPercent, expected);
      assert.equal(result.windows[0].at, offset > 0 ? at + 1002 : at);
      assert.equal(result.canStart, expected < 95);
      assert.equal(m.ingest(current, at + 1003, true).canStart, true);
    }
  }
});

test('a corrected expiry cannot consume undated usage already observed at the boundary', () => {
  const end = now / 1000;
  const data = (usedPercent, resetsAt) => ({ rateLimits: { primary: { usedPercent, resetsAt } } });
  for (const delayed of [false, true]) {
    for (const [old, recent] of [[5, 98], [98, 5]]) {
      const m = make(), updates = new Map();
      m.ingest(data(old, end + 1), now - 1, true);
      m.ingest(data(recent), now, false, updates);
      if (delayed) m.ingest(data(5, end), now + 2, false, updates);
      assert.equal(m.ingest(data(5, end), now + 3, true, updates).health, 'unknown');
      const fresh = m.ingest(data(5, reset), now + 4);
      assert.equal(fresh.windows[0].usedPercent, recent);
      assert.equal(fresh.canStart, recent < 95);
    }
  }
});

test('a late event explicitly tied to the old period cannot block a confirmed reset', () => {
  const m = make(), updates = new Map(), expires = now / 1000 + 1;
  m.ingest(payload(5, 5, expires), now, false, updates);
  m.ingest(payload(99, 5, expires), now + 1001, false, updates);
  const result = m.ingest(payload(5), now + 1002, true, updates);
  assert.equal(result.canStart, true);
  assert.equal(result.windows[0].at, now + 1002);
});

test('an overlapping full read cannot roll back a reset or erase an account block', () => {
  const m = make(), updates = new Map();
  m.ingest({ rateLimits: { primary: window(10, reset + 1000) } }, now, false, updates);
  m.ingest({ rateLimits: { spendControlReached: true } }, now + 1, false, updates);
  const result = m.ingest(payload(100, 0), now + 2, true, updates);
  assert.equal(result.health, 'blocked');
  assert.equal(result.windows[0].remaining, 90);
  assert.equal(result.canStart, false);
  assert.equal(m.ingest(payload(10, 0, reset + 1000), now + 3, true).canStart, true);
});

const berlin = days => ({ weekdayThresholds: { timeZone: 'Europe/Berlin', days } });
const monday = Date.parse('2026-12-28T22:59:59Z');
const stricter = { warningRemaining: 35, handoffRemaining: 25 };

test('an update with usage alone cannot hide five-hour thresholds in the full reply', () => {
  const m = make(berlin({ mon: stricter })), updates = new Map();
  m.ingest({ rateLimits: { primary: window(10, null, 10080) } }, monday - 1, true);
  m.ingest({ rateLimits: { primary: { usedPercent: 76 } } }, monday, false, updates);
  const resetsAt = monday / 1000 + 3600;
  const result = m.ingest(payload(75, 0, resetsAt), monday + 1, true, updates);
  assert.equal(result.canStart, false);
  assert.equal(result.windows[0].profiled, true);
  assert.equal(result.windows[0].resetsAt, resetsAt);
});

test('a delayed date cannot eclipse a later explicit window duration in the same poll', () => {
  const date = monday / 1000 + 300;
  const data = (usedPercent, resetsAt, windowDurationMins) =>
    ({ rateLimits: { primary: { usedPercent, resetsAt, windowDurationMins } } });
  for (const [old, latest] of [[10080, 300], [300, 10080]]) {
    const m = make(berlin({ mon: stricter })), updates = new Map();
    m.ingest(data(5, date + 1, old), monday, true);
    m.ingest(data(5, date, old), monday + 1, false, updates);
    m.ingest(data(76, null, latest), monday + 2, false, updates);
    const result = m.ingest(data(5, date, old), monday + 3, true, updates);
    assert.equal(result.windows[0].windowDurationMins, latest);
    assert.equal(result.windows[0].at, monday + 2);
    assert.equal(result.canStart, latest !== 300);
  }
});

test('a delayed expired window cannot give inherited durations priority over the full reply', () => {
  const end = monday / 1000, current = end + 3600;
  for (const slot of ['primary', 'secondary']) {
    const data = (usedPercent, resetsAt, windowDurationMins) => ({ rateLimits: { [slot]: { usedPercent, resetsAt, windowDurationMins } } });
    for (const [prior, reply] of [[10080, 300], [300, 10080]]) {
      for (const explicit of [false, true]) {
        const undated = explicit ? data(76, null, prior) : data(76);
        const expired = data(2, end - 1, explicit ? reply : prior);
        for (const events of [[undated, data(2, end - 1)], [undated, expired], [expired, undated], [undated, expired, data(5, current)]]) {
          const m = make(berlin({ mon: stricter })), updates = new Map();
          m.ingest(data(10, null, prior), monday - 1, true);
          events.forEach((event, i) => m.ingest(event, monday + i, false, updates));
          const result = m.ingest(data(75, current, reply), monday + 3, true, updates);
          const expected = explicit ? prior : reply;
          assert.equal(result.windows[0].usedPercent, 76);
          assert.equal(result.windows[0].resetsAt, current);
          assert.equal(result.windows[0].windowDurationMins, expected);
          assert.equal(result.windows[0].profiled, expected === 300);
          assert.equal(result.windows[0].severity, expected === 300 ? 'handoff' : null);
          assert.equal(result.canStart, expected !== 300);
        }
      }
    }
  }
});

test('only an explicit 300-minute duration gets the override, in either slot', () => {
  const resetsAt = monday / 1000 + 1000;
  for (const short of ['primary', 'secondary']) {
    const other = short === 'primary' ? 'secondary' : 'primary';
    for (const duration of [10080, null, '300']) {
      const rateLimits = { [short]: window(75, resetsAt), [other]: window(70, resetsAt, duration) };
      const result = make(berlin({ mon: stricter })).ingest({ rateLimits }, monday, true);
      assert.equal(result.canStart, false);
      assert.deepEqual(result.actions.map(({ key, severity }) => [key, severity]), [[`codex/${short}`, 'handoff']]);
      assert.equal(make().ingest({ rateLimits }, monday, true).canStart, true);
    }
  }
  const rateLimits = { primary: window(70, resetsAt), secondary: window(97, resetsAt, 10080) };
  const result = make(berlin({ mon: { warningRemaining: 8, handoffRemaining: 5 } })).ingest({ rateLimits }, monday, true);
  assert.equal(result.canStart, false);
  assert.equal(result.actions[0].key, 'codex/secondary');
});

test('omitted days fall back to the configured top-level thresholds', () => {
  const m = make({ ...berlin({ tue: stricter }), warningRemaining: 16, handoffRemaining: 6 });
  const result = m.ingest(payload(84, 0, monday / 1000 + 3600), monday, true);
  assert.equal(result.canStart, true);
  assert.equal(result.actions[0].severity, 'warning');
});

for (const [season, before, after] of [
  ['winter', '2026-12-28T22:59:59Z', '2026-12-28T23:00:00Z'],
  ['summer', '2027-03-29T21:59:59Z', '2027-03-29T22:00:00Z'],
]) {
  test(`Berlin ${season} Monday-to-Tuesday midnight reevaluates the same measurement`, () => {
    const start = Date.parse(before), midnight = Date.parse(after);
    const resetsAt = start / 1000 + 10000;
    const m = make(berlin({ mon: { warningRemaining: 30, handoffRemaining: 15 }, tue: stricter }));
    const first = m.ingest(payload(75, 0, resetsAt), start, true);
    assert.deepEqual(first.actions.map(a => a.severity), ['warning']);
    assert.equal(first.canStart, true);
    const rollover = m.evaluate(midnight);
    assert.equal(rollover.windows[0].at, start);
    assert.equal(rollover.windows[0].resetsAt, resetsAt);
    assert.equal(rollover.canStart, false);
    assert.deepEqual(rollover.actions.map(a => a.severity), ['handoff']);
    assert.deepEqual(m.evaluate(midnight + 1).actions, []);
  });
}

test('a relaxed threshold rearms escalation without repeating a same-window warning', () => {
  const resetsAt = monday / 1000 + 10000;
  const config = berlin({ mon: stricter, tue: { warningRemaining: 30, handoffRemaining: 15 } });
  const m = make(config);
  assert.deepEqual(m.ingest(payload(75, 0, resetsAt), monday, true).actions.map(a => a.severity), ['handoff']);
  const restarted = new LimitMonitor(validateConfig(config), m.saved());
  const tuesday = restarted.ingest(payload(75, 0, resetsAt), monday + 1000, true);
  assert.equal(tuesday.canStart, true);
  assert.deepEqual(tuesday.actions, []);
  const critical = restarted.ingest(payload(85, 0, resetsAt), monday + 2000, true);
  assert.equal(critical.canStart, false);
  assert.deepEqual(critical.actions.map(a => a.severity), ['handoff']);
});

test('profile validation rejects malformed days, percentages and time zones', () => {
  for (const input of [
    [], { timeZone: 'Europe/Berlin' }, { days: { mon: stricter } },
    { timeZone: '+01:00', days: { mon: stricter } },
    { timeZone: 'Europe/Invalid', days: { mon: stricter } },
    { ...berlin({ mon: stricter }).weekdayThresholds, extra: true },
    ...[{}, [], { monday: stricter }, { MON: stricter }, { mon: null },
      { mon: { warningRemaining: 35 } }, { mon: { ...stricter, extra: true } },
      { mon: { warningRemaining: 20, handoffRemaining: 20 } },
      { mon: { warningRemaining: 110, handoffRemaining: 5 } },
      { mon: { warningRemaining: 35, handoffRemaining: -1 } },
      { mon: { warningRemaining: '35', handoffRemaining: 25 } },
    ].map(days => berlin(days).weekdayThresholds),
  ]) assert.throws(() => validateConfig({ weekdayThresholds: input }), /weekdayThresholds/);
});

test('a relaxed profile cannot clear missing, stale or expired data or reported account blocks', () => {
  const config = berlin({ tue: { warningRemaining: 5, handoffRemaining: 0 } });
  const midnight = monday + 1000, resetsAt = midnight / 1000;
  for (const [observed, resetTime, missing, issue] of [
    [monday, resetsAt + 1000, true, /invalid/],
    [midnight - 181000, resetsAt + 1000, false, /stale/],
    [monday, resetsAt, false, /reset needs fresh confirmation/],
  ]) {
    const m = make(config);
    m.ingest(payload(0, 0, resetTime), observed, true);
    if (missing) m.ingest({ rateLimits: { primary: window(0, resetTime) } }, observed, true);
    const result = m.evaluate(midnight);
    assert.equal(result.canStart, false);
    assert.equal(result.health, 'unknown');
    assert.match(result.issues.join('; '), issue);
  }
  for (const block of [{ spendControlReached: true }, { rateLimitReachedType: 'primary' }]) {
    const m = make(config);
    m.ingest({ rateLimits: { ...payload(0, 0, resetsAt + 1000).rateLimits, ...block } }, monday, true);
    assert.equal(m.evaluate(midnight).health, 'blocked');
    assert.equal(m.evaluate(midnight).canStart, false);
  }
});

test('ordinary usage denial survives sparse events, a reset and restart without overriding other limits', () => {
  const m = make({ limitIds: ['codex'] });
  assert.equal(m.ingest({ ...payload(), ordinaryUsageAllowed: null }, now, true).canStart, true);
  const blocked = m.ingest({ ...payload(), ordinaryUsageAllowed: false }, now, true);
  assert.equal(blocked.health, 'blocked');
  assert.equal(m.ingest(payload(0, 0, reset + 100), now + 1).canStart, false);
  const restored = new LimitMonitor(validateConfig(), m.saved());
  assert.equal(restored.ingest(payload(0, 0, reset + 200), now + 2, true).canStart, false);
  assert.equal(restored.ingest({ ...payload(100), ordinaryUsageAllowed: true }, now + 3, true).canStart, false);
  assert.equal(restored.ingest(payload(), now + 4, true).canStart, true);
});

test('an explicit account denial during a read needs a subsequent full confirmation', () => {
  const m = make(), updates = new Map();
  const allowed = { ...payload(), ordinaryUsageAllowed: true };
  m.ingest(allowed, now, true);
  const denial = m.ingest({ ordinaryUsageAllowed: false }, now + 1, false, updates);
  assert.equal(denial.health, 'blocked');
  assert.equal(denial.actions[0].severity, 'handoff');
  assert.equal(m.ingest(allowed, now + 2, false, updates).canStart, false);
  assert.equal(m.ingest(allowed, now + 3, true, updates).canStart, false);
  const restored = new LimitMonitor(validateConfig(), m.saved());
  assert.equal(restored.ingest(payload(), now + 4, true).canStart, false);
  assert.equal(m.ingest(allowed, now + 5, true, new Map()).canStart, true);
});

test('resuming a monitor keeps the preview immutable, including nested warning history', () => {
  const saved = { expected: { 'codex/primary': true }, sent: { 'codex/primary': { severity: 'handoff', reset } } };
  const before = structuredClone(saved);
  const monitor = new LimitMonitor(validateConfig(), saved);
  const result = monitor.ingest(payload(85, 10), now, true);
  monitor.rearmHandoffs(result.windows);
  assert.equal(monitor.saved().sent['codex/primary'].severity, 'warning');
  assert.equal(monitor.saved().expected['codex/secondary'], true);
  assert.deepEqual(saved, before);
});

test('a reset timestamp learned after a warning rearms the next period only', () => {
  const m = make();
  assert.equal(m.ingest(payload(85, 5, null), now, true).actions[0]?.severity, 'warning');
  assert.deepEqual(m.ingest(payload(85, 5, reset), now + 1).actions, []);
  const resumed = new LimitMonitor(validateConfig(), m.saved());
  assert.equal(resumed.ingest(payload(85, 5, reset + 18000), reset * 1000, true).actions[0]?.severity, 'warning');
});

test('window policy uses measured duration and inclusive boundaries independently of slot order', () => {
  for (const [name, minutes, warn, hold] of [
    ['primary', 300, 15, 5], ['primary', 10080, 10, 3],
    ['secondary', 1440, 20, 5], ['primary', null, 20, 5], ['individual', 10080, 20, 5],
  ]) {
    for (const [left, severity] of [[warn + 0.01, null], [warn, 'warning'], [hold + 0.01, 'warning'], [hold, 'handoff']]) {
      assert.deepEqual(resolveWindowPolicy(name, window(100 - left, reset, minutes)),
        { warningRemaining: warn, handoffRemaining: hold, severity });
    }
  }
  for (const readings of [[window(86), window(91, reset, 10080)], [window(95), window(96, reset, 10080)]]) {
    const expected = readings[0].usedPercent === 95 ? 'handoff' : 'warning';
    for (const [a, b] of [readings, readings.toReversed()]) {
      assert.equal(resolveWindowPolicy('primary', a).severity, a === readings[0] ? expected : 'warning');
      assert.equal(resolveWindowPolicy('secondary', b).severity, b === readings[0] ? expected : 'warning');
    }
  }
});

test('explicit window policies preserve legacy pairs and scope weekday overrides to five hours', () => {
  const pair = (warningRemaining, handoffRemaining) => ({ warningRemaining, handoffRemaining });
  const five = window(83), week = window(83, reset, 10080);
  const decide = (reading, policy) => resolveWindowPolicy('primary', reading, policy);
  const legacy = { global: pair(20, 5) };
  for (const reading of [five, week]) {
    assert.equal(decide(reading, {}).severity, null);
    assert.equal(decide(reading, legacy).severity, 'warning');
    assert.equal(decide(reading, { global: pair(30, 15), mode: 'pause' }).severity, 'handoff');
  }
  const custom = { ...legacy, fiveHour: pair(30, 15), weekly: pair(12, 4) };
  assert.deepEqual(decide(five, custom), { ...custom.fiveHour, severity: 'warning' });
  const monday = { ...custom, weekday: pair(25, 18) };
  assert.deepEqual(decide(five, monday), { ...monday.weekday, severity: 'handoff' });
  assert.deepEqual(decide(week, monday), { ...custom.weekly, severity: null });
  assert.deepEqual(decide(window(83, reset, 60), monday), { ...legacy.global, severity: 'warning' });
});

test('validated defaults survive serialization without changing explicit managed thresholds', () => {
  const week = { rateLimits: { primary: window(96, reset, 10080) } };
  const config = validateConfig();
  const saved = JSON.parse(JSON.stringify(config));
  for (const policy of [config, validateConfig(saved)]) {
    const result = new LimitMonitor(policy).ingest(week, now, true);
    assert.equal(result.canStart, true);
    assert.deepEqual(result.windows.map(w => w.severity), ['warning']);
  }
  for (const policy of [{ warningRemaining: 20, handoffRemaining: 5 }, { warningRemaining: 20 }, { handoffRemaining: 5 }]) {
    assert.equal(make(policy).ingest(week, now, true).canStart, false);
  }
  const weekly = { warningRemaining: 12, handoffRemaining: 6 };
  assert.equal(make({ windowThresholds: { weekly } }).ingest(week, now, true).canStart, false);
  for (const invalid of [{ weekly: {} }, { weekly: { warningRemaining: 10 } }, { monthly: weekly }, null]) {
    assert.throws(() => validateConfig({ windowThresholds: invalid }));
  }
});
