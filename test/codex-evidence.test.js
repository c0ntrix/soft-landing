import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { Readable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { checkProfile, quotaHook } from '../skills/codex/quota.mjs';

const reset = 4102444800;
const usage = (usedPercent, resetsAt = reset) => ({ rateLimits: { primary: { usedPercent, resetsAt } } });
const critical = usage(96), healthy = usage(12);
const invalid = [usage(null), usage(4, 'broken'), { rateLimitsByLimitId: { codex: null } }];
const denied = { rateLimits: { spendControlReached: true } };

async function run({ before = [], during = [], reply = {} }, event = 'UserPromptSubmit') {
  const rpc = new EventEmitter();
  const notify = params => rpc.emit('notification', { method: 'account/rateLimits/updated', params });
  rpc.initialize = async () => before.forEach(notify);
  rpc.request = async () => {
    during.forEach(notify);
    if (reply instanceof Error) throw reply;
    return reply;
  };
  rpc.close = () => { rpc.closed = true; };
  const input = Readable.from([Buffer.from(JSON.stringify({ hook_event_name: event }))]);
  const env = { CODEX_HOME: fileURLToPath(new URL('./empty-profile', import.meta.url)) };
  const output = await quotaHook(event, { input, env, check: config => checkProfile(config, rpc) });
  assert.equal(rpc.listenerCount('notification'), 0);
  assert.equal(rpc.closed, true);
  assert.doesNotMatch(JSON.stringify(output), /private/);
  return output;
}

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

test('unlimited individual credit retires an initial pause only after a full read', async () => {
  const cap = { rateLimits: { individualLimit: { remainingPercent: 4, resetsAt: reset } } };
  const unlimited = { rateLimits: { ...healthy.rateLimits, individualLimit: { limit: 'unlimited' } } };
  assert.equal((await run({ before: [cap], reply: healthy })).decision, 'block');
  assert.equal((await run({ during: [cap], reply: unlimited })).decision, 'block');
  assert.deepEqual(await run({ before: [cap], reply: unlimited }), {});
});
