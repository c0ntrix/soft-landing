import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { Readable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { defaults } from '#app/config.js';
import { AppServer } from '#app/rpc.js';
import { checkProfile, quotaHook } from '../skills/codex/quota.mjs';

const reset = 4102444800;
const usage = (usedPercent, resetsAt = reset) => ({ rateLimits: { primary: { usedPercent, resetsAt } } });
const critical = usage(96), healthy = usage(12);
const invalid = [usage(null), usage(4, 'broken'), { rateLimitsByLimitId: { codex: null } }];
const denied = { rateLimits: { spendControlReached: true } };
const policy = (warningRemaining, handoffRemaining) => ({ handoffRemaining: 10, weekdayThresholds: { timeZone: 'UTC',
  days: Object.fromEntries(['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'].map(k => [k, { warningRemaining, handoffRemaining }])) } });

function fakeServer({ before = [], during = [], reply = {} }) {
  const rpc = new EventEmitter();
  const notify = params => rpc.emit('notification', { method: 'account/rateLimits/updated', params });
  rpc.initialize = async () => before.forEach(notify);
  rpc.request = async () => {
    during.forEach(notify);
    if (reply instanceof Error) throw reply;
    return reply;
  };
  rpc.close = () => { rpc.closed = true; };
  return rpc;
}

async function run({ settings, ...scenario }, event = 'UserPromptSubmit') {
  const rpc = fakeServer(scenario);
  const input = Readable.from([Buffer.from(JSON.stringify({ hook_event_name: event }))]);
  const env = { CODEX_HOME: fileURLToPath(new URL('./empty-profile', import.meta.url)) };
  const output = await quotaHook(event, { input, env, check: config => checkProfile({ ...config, ...settings }, rpc) });
  assert.equal(rpc.listenerCount('notification'), 0);
  assert.equal(rpc.closed, true);
  assert.doesNotMatch(JSON.stringify(output), /private/);
  return output;
}

test('a notification alone cannot certify a complete quota check when the reply contains no readings', async () => {
  for (const reply of [{}, { rateLimits: {} }, { ordinaryUsageAllowed: true }, { rateLimitsByLimitId: {} }]) {
    const scenario = { during: [healthy], reply };
    const status = await checkProfile(defaults, fakeServer(scenario));
    assert.equal(status.health, 'unknown');
    assert.equal(status.canStart, false);
    assert.match((await run(scenario)).systemMessage, /could not check/);
    const warning = await run({ during: [usage(85)], reply });
    assert.match(warning.systemMessage, /15% remaining[\s\S]*incomplete/);
    assert.match(warning.hookSpecificOutput.additionalContext, /Save at the next safe point/);
    const held = await run({ during: [critical], reply });
    assert.equal(held.decision, 'block');
    assert.match(held.reason, /4% remaining[\s\S]*incomplete/);
  }
  assert.deepEqual(await run({ during: [healthy], reply: healthy }), {});
});

test('a denial keeps the hold but cannot make a notification into a complete quota read', async () => {
  for (const scenario of [
    { during: [{ rateLimits: { ...critical.rateLimits, spendControlReached: true } }] },
    { during: [healthy], reply: { ordinaryUsageAllowed: false } },
    { during: [{ ...critical, ordinaryUsageAllowed: false }] },
  ]) {
    const status = await checkProfile(defaults, fakeServer(scenario));
    assert.equal(status.health, 'unknown');
    assert.equal(status.canStart, false);
    assert.equal(status.blocked, true);
    const held = await run(scenario);
    assert.equal(held.decision, 'block');
    assert.match(held.reason, /usage blocked[\s\S]*incomplete/);
  }
  assert.equal((await checkProfile(defaults, fakeServer({ reply: { ...critical, ordinaryUsageAllowed: false } }))).health, 'blocked');
});

test('a different Codex profile cannot supply a warning or pause during initialization', async () => {
  for (const params of [usage(85), critical, denied, { ordinaryUsageAllowed: false }]) {
    const rpc = Object.assign(new EventEmitter(), {
      expectedHome: fileURLToPath(new URL('../', import.meta.url)),
      initialize: AppServer.prototype.initialize,
      async request(method) {
        assert.equal(method, 'initialize');
        this.emit('notification', { method: 'account/rateLimits/updated', params });
        return { codexHome: fileURLToPath(new URL('./', import.meta.url)) };
      },
      close() { this.closed = true; },
    });
    await assert.rejects(checkProfile(defaults, rpc), /could not confirm the original profile/);
    assert.equal(rpc.listenerCount('notification'), 0);
    assert.equal(rpc.closed, true);
  }
});

test('a warning before a disconnect still requests a save without claiming a complete read', async () => {
  const scenario = { during: [usage(85)], reply: new Error('private failure') };
  for (const event of ['UserPromptSubmit', 'PostToolUse']) {
    const result = await run(scenario, event);
    assert.equal(result.decision, undefined);
    assert.match(result.systemMessage, /15% remaining/);
    assert.match(result.hookSpecificOutput.additionalContext, /Save at the next safe point/);
  }
  const status = await checkProfile(defaults, fakeServer(scenario));
  assert.equal(status.health, 'unknown');
  assert.equal(status.canStart, false);
  assert.doesNotMatch(JSON.stringify(status), /private/);
  for (const pause of [critical, denied]) {
    assert.equal((await run({ ...scenario, during: [usage(85), pause] })).decision, 'block');
  }
});

test('an unrelated window cannot erase a fresh warning while the read is incomplete', async () => {
  const before = [usage(85)];
  const secondary = { rateLimits: { secondary: healthy.rateLimits.primary } };
  const other = { rateLimitsByLimitId: { 'codex/other': healthy.rateLimits } };
  for (const during of [[], [secondary], [other]]) {
    for (const reply of [new Error('private failure'), {}, secondary]) {
      const result = await run({ before, during, reply });
      assert.match(result.systemMessage, /15% remaining/);
      assert.match(result.hookSpecificOutput.additionalContext, /Save at the next safe point/);
    }
  }
  assert.deepEqual(await run({ before, during: [secondary], reply: healthy }), {});
  for (const during of [[healthy], [usage(null)], [usage(85, 1)]]) {
    const result = await run({ before, during, reply: new Error('private failure') });
    assert.match(result.systemMessage, /could not check/);
    assert.equal(result.hookSpecificOutput, undefined);
  }
  const cap = { rateLimits: { individualLimit: { remainingPercent: 15, resetsAt: reset } } };
  const unlimited = { rateLimits: { individualLimit: { limit: 'unlimited' } } };
  assert.match((await run({ before: [cap], reply: unlimited })).systemMessage, /could not check/);
});

test('a failed read cannot turn healthy, malformed or expired usage into a save request', async t => {
  const reply = new Error('private failure');
  for (const during of [[], [healthy], [usage('85')], [usage(85, 'broken')], [usage(85, 1)], [usage(85), usage(null)]]) {
    const result = await run({ during, reply });
    assert.match(result.systemMessage, /could not check/);
    assert.equal(result.hookSpecificOutput, undefined);
  }
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  for (const during of [[], [{ rateLimits: { secondary: healthy.rateLimits.primary } }]]) {
    const rpc = fakeServer({ before: [usage(85)], during, reply });
    const read = rpc.request;
    rpc.request = async () => {
      t.mock.timers.tick(defaults.staleSeconds * 1000 + 1);
      return read();
    };
    await assert.rejects(checkProfile(defaults, rpc), reply);
  }
});

test('initial quota evidence survives a missing or damaged pool and unrelated valid readings', async () => {
  const other = { rateLimitsByLimitId: { codex: {}, 'codex/private': healthy.rateLimits } };
  const partial = { rateLimits: { ...invalid[0].rateLimits, secondary: healthy.rateLimits.primary } };
  const missing = [{}, { rateLimits: {} }, { rateLimitsByLimitId: [] }, { rateLimitsByLimitId: { private: healthy.rateLimits } }];
  for (const event of [critical, denied, { rateLimits: { rateLimitReachedType: 'primary' } }]) {
    for (const reply of [...missing, other, partial, ...invalid]) {
      assert.equal((await run({ before: [event], reply })).decision, 'block');
    }
  }
  const weekly = { rateLimits: { secondary: { usedPercent: 99, windowDurationMins: 10080 } } };
  assert.match((await run({ before: [weekly], reply: healthy })).reason, /7d · 1% remaining/);
});

test('spend recovery alone cannot revoke an independent rate denial', async () => {
  const rate = { rateLimits: { rateLimitReachedType: 'rate_limit_reached' } };
  const reply = { rateLimits: { spendControlReached: false, primary: { usedPercent: null } } };
  for (const before of [[rate], [rate, denied], [denied, rate]]) {
    assert.equal((await run({ before, reply })).decision, 'block');
    assert.deepEqual(await run({ before, reply: healthy }), {});
  }
  assert.match((await run({ before: [denied], reply })).systemMessage, /could not check/);
});

test('a different window in the same pool cannot clear a denial on an incomplete read', async () => {
  const weekly = { rateLimits: { secondary: { usedPercent: 3, resetsAt: reset } } };
  for (const block of [{ rateLimitReachedType: 'rate_limit_reached' }, { spendControlReached: true }]) {
    const before = [{ rateLimits: { ...healthy.rateLimits, ...block } }];
    // A notification can fill the gap in the merged view, but it is not the reply.
    for (const during of [[], [healthy]]) {
      const partial = { before, during, reply: weekly };
      assert.equal((await run(partial)).decision, 'block');
      assert.match((await run(partial, 'PostToolUse')).systemMessage, /pause/);
    }
    const complete = { rateLimits: { ...healthy.rateLimits, ...weekly.rateLimits } };
    assert.deepEqual(await run({ before, reply: complete }), {});
    const cleared = { rateLimits: { ...weekly.rateLimits, spendControlReached: false } };
    assert.equal((await run({ before, reply: cleared })).decision, block.spendControlReached ? undefined : 'block');
  }
});

test('a malformed window cannot disappear from the same check that reported a denial', async () => {
  const damaged = { primary: { usedPercent: 101, resetsAt: reset } };
  const weekly = { rateLimits: { secondary: { usedPercent: 3, resetsAt: reset } } };
  for (const block of [{ rateLimitReachedType: 'rate_limit_reached' }, { spendControlReached: true }]) {
    const before = [{ rateLimits: { ...block, ...damaged } }];
    const bare = [{ rateLimits: block }];
    assert.equal((await run({ before, reply: weekly })).decision, 'block');
    assert.equal((await run({ before: bare, during: [{ rateLimits: damaged }], reply: weekly })).decision, 'block');
    assert.deepEqual(await run({ before, reply: healthy }), {});
    // Both slots are optional. A bare denial does not prove a primary exists.
    assert.deepEqual(await run({ before: bare, reply: weekly }), {});
  }
});

test('denial recovery respects retired allowances and exact pool IDs', async () => {
  const cap = { remainingPercent: 80, resetsAt: reset };
  const pool = { ...healthy.rateLimits, individualLimit: cap, spendControlReached: true };
  const before = [{ rateLimitsByLimitId: { codex: pool, 'codex/other': { secondary: healthy.rateLimits.primary } } }];
  const partial = { rateLimitsByLimitId: { codex: healthy.rateLimits, 'codex/other': { individualLimit: cap } } };
  assert.equal((await run({ before, reply: partial })).decision, 'block');
  const unlimited = { rateLimits: { ...healthy.rateLimits, individualLimit: { limit: 'unlimited' } } };
  // The missing, separate pool makes the result unknown without keeping the first pool blocked.
  assert.match((await run({ before, reply: unlimited })).systemMessage, /could not check/);
  for (const during of [[{ rateLimits: { individualLimit: cap } }], [{ rateLimitsByLimitId: { codex: null } }]]) {
    assert.equal((await run({ before, during, reply: unlimited })).decision, 'block');
  }
});

test('a malformed overlap cannot erase a measured pause in either direction', async () => {
  for (const bad of invalid) {
    for (const scenario of [
      { during: [critical], reply: bad },
      { during: [bad], reply: critical },
      { during: [critical, bad], reply: new Error('private failure') },
    ]) {
      assert.match((await run(scenario)).reason, /4% remaining/);
      assert.match((await run(scenario, 'PostToolUse')).hookSpecificOutput.additionalContext, /end this turn/);
    }
    assert.match((await run({ during: [bad], reply: healthy })).systemMessage, /could not check/);
  }
});

test('a millisecond timestamp cannot masquerade as a new period', async () => {
  const stale = Date.parse('2026-12-26T14:00:00Z');
  for (const name of ['primary', 'secondary', 'individualLimit']) {
    const reading = (remaining, resetsAt) => ({ rateLimits: { [name]: {
      usedPercent: 100 - remaining, remainingPercent: remaining, resetsAt,
    } } });
    const result = await run({ during: [reading(1, reset)], reply: reading(95, stale) });
    assert.match(result.reason, /1% remaining/);
    assert.match((await run({ reply: reading(1, stale) })).systemMessage, /could not check/);
  }
});

test('a fresh read can correct initialization, while overlapping evidence needs a new period', async () => {
  for (const reply of [healthy, usage(12, reset - 1), usage(12, reset + 1)]) {
    assert.deepEqual(await run({ before: [critical], reply }), {});
  }
  const allowed = { rateLimits: { ...healthy.rateLimits, spendControlReached: false }, ordinaryUsageAllowed: true };
  const block = { ...denied, ordinaryUsageAllowed: false };
  assert.deepEqual(await run({ before: [block], reply: allowed }), {});
  assert.equal((await run({ during: [block], reply: allowed })).decision, 'block');
  assert.equal((await run({ during: [denied, allowed], reply: healthy })).decision, 'block');
  assert.equal((await run({ during: [critical], reply: healthy })).decision, 'block');
  assert.deepEqual(await run({ during: [critical], reply: usage(12, reset + 1) }), {});
  assert.match((await run({ before: [usage(99, 1)] })).systemMessage, /could not check/);
});

test('initialization cannot change what an event actually measured during the read', async () => {
  const before = [usage(89, reset + 1)];
  const during = [usage(95)];
  for (const reply of [{}, ...invalid, new Error('private failure')]) {
    assert.match((await run({ before, during, reply })).reason, /5% remaining/);
  }
  assert.match((await run({ before, during, reply: usage(89) })).reason, /5% remaining/);
  assert.equal((await run({ before, during, reply: usage(89, reset + 1) })).decision, undefined);
  // The peak before the read must not be copied into an overlapping update.
  const lower = { before: [usage(95)], during: [usage(89)], reply: usage(89) };
  assert.match((await run(lower)).systemMessage, /11% remaining/);
  for (const reply of [{}, ...invalid, new Error('private failure')]) {
    assert.equal((await run({ ...lower, reply })).decision, 'block');
  }
});

test('weekday thresholds survive a sparse update until the reply corrects the duration', async () => {
  const settings = policy(35, 25);
  const window = (usedPercent, windowDurationMins) => ({ rateLimits: { primary: { usedPercent, windowDurationMins, resetsAt: reset } } });
  const before = [window(1, 300)], during = [window(77)];
  for (const reply of [{}, window(77), window(77, 300)]) {
    assert.match((await run({ settings, before, during, reply })).reason, /5h · 23% remaining/);
  }
  assert.deepEqual(await run({ settings, before, during, reply: window(77, 10080) }), {});
});

test('an invalid overlap cannot switch a sparse five-hour reading to the default thresholds', async () => {
  const hour = { rateLimits: { primary: { usedPercent: 1, windowDurationMins: 300, resetsAt: reset } } };
  for (const [before, start] of [[[hour], []], [[], [hour]]]) {
    const strict = { settings: policy(35, 25), before };
    const relaxed = { settings: policy(10, 5), before };
    for (const bad of [usage(null), usage(4, 'broken')]) {
      const reading = await run({ ...strict, during: [...start, bad], reply: usage(77) });
      assert.match(reading.reason, /5h · 23% remaining/);
      const sparse = await run({ ...relaxed, during: [...start, usage(92)], reply: bad });
      assert.equal(sparse.decision, undefined);
      const next = await run({ ...relaxed, during: [...start, bad], reply: usage(92, reset + 1) });
      assert.match(next.reason, /8% remaining/);
    }
  }
});

test('a late duration classifies the measured peak even after a broken update', async () => {
  const hour = { rateLimits: { primary: { usedPercent: 10, windowDurationMins: 300, resetsAt: reset } } };
  const broken = usage(null);
  for (const [settings, peak, pause] of [[policy(35, 25), usage(77), true], [policy(10, 5), usage(92), false]]) {
    for (const scenario of [
      { before: [hour, broken], during: [peak], reply: healthy },
      { during: [peak, broken], reply: hour },
      { during: [peak, hour, broken], reply: healthy },
      { during: [peak, hour], reply: broken },
      { during: [peak, hour, broken], reply: new Error('private failure') },
    ]) {
      const result = await run({ settings, ...scenario });
      if (pause) assert.match(result.reason, /5h · 23% remaining/);
      else assert.equal(result.decision, undefined);
    }
  }
});

test('malformed overlap cannot revive an older period or drop usage after expiry', async t => {
  const broken = usage(null);
  const old = await run({ during: [usage(12, reset + 60), broken], reply: critical });
  assert.equal(old.decision, undefined);
  const now = Math.floor(Date.now() / 1000);
  t.mock.timers.enable({ apis: ['Date'], now: now * 1000 });
  const rpc = fakeServer({});
  rpc.request = async () => {
    const notify = params => rpc.emit('notification', { method: 'account/rateLimits/updated', params });
    notify(usage(99, now + 1));
    t.mock.timers.tick(1500);
    notify(usage(96, null));
    notify(broken);
    return healthy;
  };
  const status = await checkProfile(defaults, rpc);
  assert.equal(status.health, 'unknown');
  assert.equal(status.canStart, false);
  assert.ok(status.windows.some(w => w.severity === 'handoff' && w.remaining === 4));
});

test('an undated peak cannot carry a weekday policy into a different period', async () => {
  const hour = { rateLimits: { primary: { usedPercent: 10, windowDurationMins: 300, resetsAt: reset } } };
  const next = usage(10, reset + 60);
  for (const [settings, peak, pause] of [[policy(10, 5), usage(92, null), true], [policy(35, 25), usage(77, null), false]]) {
    for (const during of [[peak], [next, peak], [peak, next]]) {
      const result = await run({ settings, before: [hour], during, reply: next });
      if (pause) assert.match(result.reason, /8% remaining/);
      else assert.deepEqual(result, {});
    }
  }
});

test('fresh undated usage survives a late expired period in either order', async () => {
  const expired = usage(98, 1);
  const recent = usage(97, null);
  for (const [during, reply] of [
    [[expired], recent], [[recent], expired], [[expired, recent], {}], [[recent, expired], new Error('private failure')],
  ]) {
    assert.match((await run({ during, reply })).reason, /3% remaining/);
  }
  assert.match((await run({ during: [expired], reply: usage(5, null) })).systemMessage, /could not check/);
});

test('a late reset cannot erase the duration of a more recent undated observation', async () => {
  const hour = { rateLimits: { primary: { usedPercent: 10, windowDurationMins: 300, resetsAt: null } } };
  const old = usage(10, 1);
  for (const [settings, peak, pause] of [[policy(35, 25), 77, true], [policy(10, 5), 92, false]]) {
    for (const scenario of [
      { before: [old, hour], reply: usage(peak) },
      { before: [hour, old], reply: usage(peak) },
      { before: [hour], during: [usage(peak, null), old] },
      { before: [hour], during: [old, usage(peak, null)] },
    ]) {
      const result = await run({ settings, ...scenario });
      if (pause) assert.match(result.reason, /5h · 23% remaining/);
      else assert.equal(result.decision, undefined);
    }
  }
});

test('an interrupted profile check uses the weekday at completion', async t => {
  const start = Date.parse('2026-12-28T23:59:59Z');
  t.mock.timers.enable({ apis: ['Date'], now: start });
  const strict = { warningRemaining: 35, handoffRemaining: 25 };
  const relaxed = { warningRemaining: 10, handoffRemaining: 5 };
  for (const [mon, tue] of [[strict, relaxed], [relaxed, strict]]) {
    for (const damaged of [true, false]) {
      t.mock.timers.setTime(start);
      const rpc = fakeServer({});
      rpc.request = async () => {
        const primary = { usedPercent: 77, windowDurationMins: 300, resetsAt: reset };
        const notify = params => rpc.emit('notification', { method: 'account/rateLimits/updated', params });
        notify({ rateLimits: { primary } });
        if (damaged) notify(usage(null));
        t.mock.timers.tick(2000);
        throw new Error('private failure');
      };
      const check = checkProfile({ ...defaults, weekdayThresholds: { timeZone: 'UTC', days: { mon, tue } } }, rpc);
      if (tue === relaxed) await assert.rejects(check, /private failure/);
      else assert.ok((await check).windows.some(w => w.severity === 'handoff'));
    }
  }
});

test('unlimited individual credit retires an initial pause only after a full read', async () => {
  const cap = { rateLimits: { individualLimit: { remainingPercent: 4, resetsAt: reset } } };
  const unlimited = { rateLimits: { ...healthy.rateLimits, individualLimit: { limit: 'unlimited' } } };
  assert.equal((await run({ before: [cap], reply: healthy })).decision, 'block');
  assert.equal((await run({ during: [cap], reply: unlimited })).decision, 'block');
  assert.deepEqual(await run({ before: [cap], reply: unlimited }), {});
});

test('a compatible 5h duration applies to a sparse reply and cannot invent a pause on a sparse overlap', async () => {
  const hour = usedPercent => ({ rateLimits: { primary: { usedPercent, windowDurationMins: 300, resetsAt: reset } } });
  const strict = { settings: policy(35, 25), before: [hour(77)] };
  assert.match((await run({ ...strict, reply: usage(77) })).reason, /5h · 23% remaining/);
  assert.match((await run({ ...strict, reply: usage(68) })).systemMessage, /5h · 32% remaining/);
  assert.deepEqual(await run({ ...strict, reply: usage(77, reset + 1) }), {});
  assert.deepEqual(await run({ ...strict, reply: usage(15) }), {});
  const expired = hour(1);
  expired.rateLimits.primary.resetsAt = 1;
  assert.deepEqual(await run({ ...strict, before: [expired], reply: usage(77, null) }), {});
  const relaxed = { settings: policy(10, 5), before: [hour(1)] };
  for (const during of [[], [usage(92)]]) {
    const warning = await run({ ...relaxed, during, reply: usage(92) });
    assert.equal(warning.decision, undefined);
    assert.match(warning.systemMessage, /5h · 8% remaining/);
  }
  for (const [before, during] of [
    [[hour(1)], [usage(92)]], [[], [hour(1), usage(92)]], [[], [usage(92), hour(92)]],
  ]) {
    const warning = await run({ ...relaxed, before, during });
    assert.equal(warning.decision, undefined);
    assert.match(warning.systemMessage, /5h · 8% remaining/);
  }
});
