import test from 'node:test';
import { mockTimers } from './mock-timers.js';
import { gitFixture } from './git-fixture.js';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Controller } from '#app/controller.js';
import { validateConfig } from '#app/config.js';
import { checkpointTools, sharePreview } from '#app/portable.js';
import { RunStore } from '#app/store.js';
import { taskPreview } from '#app/terminal.js';

// Each later reset timestamp signals a new quota period to the monitor.
const defaultReset = Math.floor(Date.now() / 1000) + 10000;
const quota = (used, resetsAt = defaultReset) => ({ rateLimits: { limitId: 'codex', primary: { usedPercent: used, windowDurationMins: 300, resetsAt } } });
class FakeRpc extends EventEmitter {
  calls = []; auth = 'chatgpt'; used = 0; turnId = 'turn';
  async initialize() { return { userAgent: 'fake' }; }
  async request(method, params) {
    this.calls.push({ method, params });
    if (method === 'account/read') return { account: { type: this.auth } };
    if (method === 'account/rateLimits/read') { if (this.outage) throw new Error('offline'); return quota(this.used, this.resetsAt); }
    if (method === 'thread/start') return { thread: { id: 'thread' }, model: 'fake' };
    if (method === 'thread/resume') return { thread: { id: 'thread', status: { type: this.resumeStatus || 'idle' }, turns: [] } };
    if (method === 'turn/steer') { if (this.steerError) throw this.steerError; return { turnId: params.expectedTurnId }; }
    if (method === 'turn/start') { this.emit('notification', { method: 'turn/started', params: { threadId: 'thread', turn: { id: this.turnId } } }); return { turn: { id: this.turnId } }; }
    return {};
  }
  reject() {} close() { this.closed = true; }
}
function create(config = {}) {
  const rpc = new FakeRpc(), events = [];
  const store = { id: 'run', save(s) { this.state = structuredClone(s); }, event(type, data) { events.push({ type, data }); }, checkpoint(cp, state) { state.checkpoint = cp; this.save(state); }, load() { return structuredClone(this.state); } };
  const c = new Controller({ cwd: process.cwd(), config: validateConfig(config), rpc, store });
  return { c, rpc, store, events };
}
function reopen(t, original, rpc) {
  const { cwd, config, store } = original;
  const controller = new Controller({ cwd, config, rpc, store });
  t.after(() => controller.close());
  return controller;
}
function holdRequest(rpc, method) {
  const request = rpc.request.bind(rpc);
  const started = Promise.withResolvers(), response = Promise.withResolvers();
  rpc.request = (name, params) => {
    if (name !== method) return request(name, params);
    rpc.calls.push({ method, params });
    started.resolve(params);
    return response.promise;
  };
  return { started: started.promise, reply: response.resolve, reject: response.reject };
}
const settle = () => new Promise(resolve => setImmediate(resolve));
function complete(rpc, id = rpc.turnId, status = 'completed') {
  rpc.emit('notification', { method: 'turn/completed', params: { threadId: 'thread', turn: { id, status } } });
}
function itemEvent(rpc, method, item, turnId = 'turn') {
  rpc.emit('notification', { method, params: { threadId: 'thread', turnId, item } });
}
function checkpointMessage(goal, nextStep = 'verify', files = []) {
  const checkpoint = { goal, completed: [], files, tests: [], open: [], uncertain: [], nextStep };
  return { type: 'agentMessage', id: goal,
    text: `<soft-landing-checkpoint>${JSON.stringify(checkpoint)}</soft-landing-checkpoint>` };
}
function saveCheckpoint(rpc, goal, turnId = rpc.turnId) {
  itemEvent(rpc, 'item/completed', checkpointMessage(goal), turnId);
}
test('preflight blocks critical quota and API billing before any model call', async () => {
  for (const kind of ['quota', 'auth']) {
    const { c, rpc } = create(); if (kind === 'quota') rpc.used = 95; else rpc.auth = 'apiKey';
    await assert.rejects(c.prepare({ goal: 'test' }));
    assert.equal(rpc.calls.some(x => ['thread/start', 'turn/start'].includes(x.method)), false); await c.close();
  }
});
test('initial warning queued until active turn, dedup, then critical escalation', async () => {
  const { c, rpc } = create(); rpc.used = 80; await c.prepare({ goal: 'test' });
  const running = c.run(); await new Promise(resolve => setImmediate(resolve)); await c.queue;
  assert.equal(rpc.calls.filter(x => x.method === 'turn/steer').length, 1);
  c.acceptLimits(quota(80)); await c.queue;
  assert.equal(rpc.calls.filter(x => x.method === 'turn/steer').length, 1);
  c.acceptLimits(quota(90)); await c.queue;
  assert.equal(rpc.calls.filter(x => x.method === 'turn/steer').length, 2);
  assert.equal(c.pauseRequested, true);
  rpc.emit('notification', { method: 'turn/completed', params: { threadId: 'thread', turn: { id: 'turn', status: 'completed' } } });
  assert.equal((await running).status, 'paused'); await c.close();
});
test('pause mode requests orderly pause already at warning', async () => {
  const { c, rpc } = create({ mode: 'pause' }); await c.prepare({ goal: 'test' });
  c.state.turnId = 'turn'; c.acceptLimits(quota(80)); await c.queue;
  assert.match(rpc.calls.at(-1).params.input[0].text, /Pause in an orderly way/); await c.close();
});
test('ambiguous steer result is journaled and never automatically retried', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: Math.floor(Date.now() / 1000) * 1000 + 999 });
  const { c, rpc, events } = create(); await c.prepare({ goal: 'test' }); c.state.turnId = 'turn';
  t.after(() => c.close());
  rpc.steerError = Object.assign(new Error('timeout'), { uncertain: true }); c.acceptLimits(quota(90)); await c.queue;
  assert.equal(c.state.warnings[0].status, 'delivery-outcome-unknown');
  t.mock.timers.tick(1); // Cross a wall-clock second within the same quota window.
  c.acceptLimits(quota(90)); await c.queue;
  assert.equal(rpc.calls.filter(x => x.method === 'turn/steer').length, 1);
  assert.equal(events.filter(x => x.type === 'steer-attempt').length, 1);
  assert.equal(events.find(x => x.type === 'steer-result').data.status, 'delivery-outcome-unknown');
});
test('a failed attempt write keeps unsent quota warnings for manual resume without replaying a pause', async t => {
  for (const failure of ['journal', 'state']) {
    const { c, rpc, store } = create({ weekdayThresholds: { timeZone: 'UTC', days: {
      tue: { warningRemaining: 20, handoffRemaining: 10 },
    } } });
    t.after(() => c.close());
    let now = Date.parse('2026-12-28T23:59:59Z');
    c.now = () => now;
    rpc.resetsAt = now / 1000 + 3600;
    await c.prepare({ goal: 'test' });
    const running = c.run(); await settle();
    const event = store.event.bind(store), save = store.save.bind(store);
    store.event = (type, data) => {
      if (failure === 'journal' && type === 'steer-attempt') {
        store.event = event;
        throw new Error('Journal unavailable');
      }
      event(type, data);
    };
    store.save = state => {
      if (failure === 'state' && state.warnings.length) {
        store.save = save;
        throw new Error('State unavailable');
      }
      save(state);
    };
    c.acceptLimits(quota(85, rpc.resetsAt));
    now += 1000; // A day change also queues another delivery before the failure.
    if (failure === 'state') await c.pause();
    await c.queue;
    assert.equal(rpc.calls.some(call => call.method === 'turn/steer'), false);
    assert.equal((await running).status, 'needs-attention');
    assert.match(store.state.error, /unavailable/);
    assert.deepEqual(store.state.warnings, []);
    assert.equal(store.state.pendingWarnings[0].key, 'codex/primary');
    const next = new FakeRpc(); next.turnId = 'retry';
    next.used = 85;
    next.resetsAt = rpc.resetsAt;
    const resumed = new Controller({ cwd: c.cwd, config: c.config, rpc: next, store, now: c.now });
    t.after(() => resumed.close());
    await resumed.prepare({ resume: true });
    const continuation = resumed.run(); await settle();
    resumed.acceptLimits(quota(85, next.resetsAt)); await resumed.queue;
    const steers = next.calls.filter(call => call.method === 'turn/steer');
    assert.equal(steers.length, 1);
    assert.match(steers[0].params.input[0].text, /^SOFT LANDING WARNING: .*"remaining":15/);
    complete(next);
    await continuation;
  }
});

test('a failed pause write leaves an earlier uncertain delivery suppressed on resume', async t => {
  const { c, rpc, store } = create();
  t.after(() => c.close());
  await c.prepare({ goal: 'test' });
  const running = c.run(); await settle();
  rpc.steerError = Object.assign(new Error('Lost receipt'), { uncertain: true });
  c.acceptLimits(quota(85)); await c.queue;
  const event = store.event.bind(store);
  store.event = (type, data) => {
    if (type === 'steer-attempt') throw new Error('Journal unavailable');
    event(type, data);
  };
  await c.pause();
  await running;
  assert.equal(rpc.calls.filter(call => call.method === 'turn/steer').length, 1);
  assert.deepEqual(store.state.warnings.map(w => w.status), ['delivery-outcome-unknown']);
  store.event = event;
  const next = new FakeRpc(); next.turnId = 'retry';
  next.used = 85;
  const resumed = reopen(t, c, next);
  await resumed.prepare({ resume: true });
  const continuation = resumed.run(); await settle();
  assert.equal(next.calls.some(call => call.method === 'turn/steer'), false);
  complete(next);
  await continuation;
});

test('only an acknowledged handoff counts as paused, even if the turn finishes before the receipt', async t => {
  for (const outcome of ['accepted', 'rejected', 'delivery-outcome-unknown']) {
    const { c, rpc, store } = create();
    t.after(() => c.close());
    await c.prepare({ goal: 'test' });
    const running = c.run(); await settle();
    saveCheckpoint(rpc, 'initial');
    itemEvent(rpc, 'item/completed', { type: 'commandExecution', id: 'later' });
    itemEvent(rpc, 'item/completed', { type: 'agentMessage', id: 'bad', text: '<soft-landing-checkpoint>{}</soft-landing-checkpoint>' });
    const notices = [];
    c.on('notice', (_, record) => notices.push(record.handoff));
    c.acceptLimits(quota(80)); await c.queue; // An accepted warning is not an accepted handoff.
    const handoff = holdRequest(rpc, 'turn/steer');
    c.acceptLimits(quota(90));
    await handoff.started;
    complete(rpc);
    assert.equal(store.state.status, 'needs-attention');
    if (outcome === 'rejected') handoff.reject(new Error('steer rejected'));
    else handoff.reply({ turnId: outcome === 'accepted' ? 'turn' : 'different' });
    const result = await running;
    assert.deepEqual(notices, [false, true]);
    assert.equal(result.status, outcome === 'accepted' ? 'paused' : 'needs-attention');
    assert.equal(store.state.status, result.status);
    if (outcome === 'accepted') assert.equal(store.state.needsAttention, null);
    else assert.match(store.state.needsAttention, /without a confirmed handoff/);
    assert.equal(store.state.warnings.at(-1).status, outcome);
    assert.equal(store.state.lastTurnCheckpointSaved, true);
    assert.equal(store.state.toolActivitySinceCheckpoint, true);
  }
});

for (const failure of ['completion save', 'receipt journal', 'receipt save']) {
  test(`a late handoff cannot hide a failed ${failure}`, async t => {
    const { c, rpc, store } = create();
    t.after(() => c.close());
    await c.prepare({ goal: 'test' });
    const running = c.run(); await settle();
    const warning = holdRequest(rpc, 'turn/steer');
    c.acceptLimits(quota(80)); await warning.started;
    const handoff = holdRequest(rpc, 'turn/steer');
    c.acceptLimits(quota(90)); await handoff.started;
    const failNext = method => {
      const original = store[method];
      store[method] = () => {
        store[method] = original;
        throw new Error(failure);
      };
    };
    // One stdout read can dispatch both replies and completion before
    // either pending steer promise gets to record its receipt.
    warning.reply({ turnId: 'turn' });
    handoff.reply({ turnId: 'turn' });
    if (failure === 'completion save') failNext('save');
    complete(rpc);
    if (failure !== 'completion save') failNext(failure === 'receipt journal' ? 'event' : 'save');
    const result = await running;
    assert.equal(result.status, 'needs-attention');
    assert.equal(store.state.status, result.status);
    assert.equal(store.state.error, failure);
    assert.equal(rpc.calls.filter(call => call.method === 'turn/steer').length, 2);
  });
}

test('a later valid checkpoint clears tool activity only once it has been saved', async t => {
  const { c, rpc, store } = create();
  t.after(() => c.close());
  await c.prepare({ goal: 'test' });
  const running = c.run(); await settle();
  const tool = { type: 'commandExecution', id: 'action' };
  itemEvent(rpc, 'item/started', tool);
  assert.equal(store.state.toolActivitySinceCheckpoint, true);
  saveCheckpoint(rpc, 'in progress');
  assert.equal(store.state.toolActivitySinceCheckpoint, false);
  itemEvent(rpc, 'item/completed', tool);
  assert.equal(store.state.toolActivitySinceCheckpoint, true);
  store.checkpoint = () => { throw new Error('disk full'); };
  saveCheckpoint(rpc, 'final');
  assert.equal((await running).status, 'needs-attention');
  assert.equal(store.state.checkpoint.goal, 'in progress');
  assert.equal(store.state.toolActivitySinceCheckpoint, true);
});

test('poll outage becomes stale pause, and monitoring never creates model turns', async () => {
  const { c, rpc } = create(); await c.prepare({ goal: 'test' }); c.state.turnId = 'turn';
  c.now = () => Date.now() + 181000; rpc.outage = true; await c.poll(); await c.queue;
  assert.equal(c.pauseRequested, true); assert.equal(rpc.calls.some(x => x.method === 'turn/start'), false); await c.close();
});
test('disconnect preserves incomplete tool outcome and stops unmanaged execution', async () => {
  const { c, rpc, store } = create(); await c.prepare({ goal: 'test' });
  const running = c.run(); await settle();
  c.onNotification({ method: 'item/started', params: { threadId: 'thread', item: { type: 'commandExecution', id: 'cmd', command: 'example' } } });
  rpc.emit('disconnect', new Error('lost connection'));
  await running;
  assert.equal(store.state.tools.cmd.status, 'outcome-unknown'); assert.equal(store.state.status, 'needs-attention'); assert.equal(rpc.closed, true);
});
test('failed turn is not reported complete; cross-thread events ignored', async () => {
  const { c, rpc } = create(); await c.prepare({ goal: 'test' });
  c.onNotification({ method: 'turn/completed', params: { threadId: 'other', turn: { status: 'completed' } } }); assert.equal(c.finished, undefined);
  const running = c.run(); await new Promise(resolve => setImmediate(resolve));
  c.onNotification({ method: 'turn/completed', params: { threadId: 'thread', turn: { id: 'turn', status: 'failed', error: { message: 'quota reached' } } } });
  const state = await running; assert.equal(state.status, 'failed'); assert.equal(state.error, 'quota reached'); await c.close();
});
test('parallel quota consumption during setup blocks turn/start', async () => {
  const { c, rpc } = create(); await c.prepare({ goal: 'test' }); rpc.used = 99;
  await assert.rejects(c.run(), /before turn start/);
  assert.equal(rpc.calls.some(x => x.method === 'turn/start'), false); await c.close();
});
test('a one-second correction to the reset cannot hide a critical event during the final read', async t => {
  const { c, rpc } = create();
  t.after(() => c.close());
  rpc.used = 89;
  rpc.resetsAt = defaultReset + 1;
  await c.prepare({ goal: 'Check the draft.' });
  c.once('running', () => complete(rpc));
  const pending = holdRequest(rpc, 'account/rateLimits/read');
  const running = c.run();
  await pending.started;
  rpc.emit('notification', { method: 'account/rateLimits/updated', params: quota(90) });
  pending.reply(quota(89));
  await assert.rejects(running, /before turn start/);
  assert.equal(c.state.status, 'waiting-for-budget');
  assert.equal(c.state.limits.windows[0].remaining, 10);
  assert.equal(rpc.calls.some(x => x.method === 'turn/start'), false);
});
test('a reset correction during the final check cannot erase an undated hold', async t => {
  const { c, rpc } = create();
  t.after(() => c.close());
  rpc.used = 89;
  await c.prepare({ goal: 'Check the draft.' });
  c.once('running', () => complete(rpc));
  const pending = holdRequest(rpc, 'account/rateLimits/read');
  const running = c.run();
  await pending.started;
  for (const params of [quota(91, null), quota(89, defaultReset + 1)]) {
    rpc.emit('notification', { method: 'account/rateLimits/updated', params });
  }
  pending.reply(quota(89, defaultReset + 1));
  await assert.rejects(running, /before turn start/);
  assert.equal(c.state.status, 'waiting-for-budget');
  assert.equal(c.state.limits.windows[0].remaining, 9);
  assert.equal(rpc.calls.some(x => x.method === 'turn/start'), false);
});

test('a final read straddling a reset can retire the previous period’s hold', async t => {
  const { c, rpc } = create();
  t.after(() => c.close());
  const start = defaultReset - 1;
  let now = start * 1000;
  c.now = () => now;
  rpc.used = 89;
  await c.prepare({ goal: 'Check the draft.' });
  now += 100;
  c.acceptLimits(quota(96));
  c.once('running', () => complete(rpc));
  const pending = holdRequest(rpc, 'account/rateLimits/read');
  const running = c.run();
  await pending.started;
  now += 150;
  c.acceptLimits(quota(3, null));
  now += 1200;
  pending.reply(quota(5, defaultReset + 18000));
  assert.equal((await running).status, 'turn-completed');
  assert.equal(c.state.limits.windows[0].remaining, 95);
  assert.equal(rpc.calls.filter(x => x.method === 'turn/start').length, 1);
});

for (const boundary of ['reset', 'stale reading', 'stricter weekday', 'new warning']) {
  test(`recheck quota when saving a start crosses a ${boundary}`, async t => {
    let now = Date.parse('2026-12-28T22:59:59.999Z');
    const { c, rpc, store } = create({ weekdayThresholds: { timeZone: 'Europe/Berlin',
      days: { tue: { warningRemaining: 35, handoffRemaining: 25 } } } });
    t.after(() => c.close());
    c.now = () => now;
    rpc.used = boundary === 'stricter weekday' ? 75 : boundary === 'new warning' ? 70 : 5;
    rpc.resetsAt = Math.ceil(now / 1000) + (boundary === 'reset' ? 0 : 18000);
    const save = store.save.bind(store);
    store.save = state => {
      save(state);
      if (state.status === 'starting') now += boundary === 'stale reading' ? 181000 : 1;
    };
    store.save({ ...c.state, status: 'paused', threadId: 'thread', lastTurnCheckpointSaved: true });
    await c.prepare({ resume: true, resumePrompt: 'Keep my edits.' });
    const running = c.run();
    if (boundary === 'new warning') {
      await settle();
      await c.queue;
      assert.equal(rpc.calls.filter(x => x.method === 'turn/steer').length, 1);
      assert.equal(store.state.warnings[0].warnings[0].severity, 'warning');
      complete(rpc);
      await running;
    } else {
      await assert.rejects(running, /before turn start/);
      assert.equal(rpc.calls.some(x => x.method === 'turn/start'), false);
      assert.equal(store.state.status, 'waiting-for-budget');
      assert.equal(store.state.pendingResumePrompt, 'Keep my edits.');
      assert.equal(store.state.unconfirmedResumePrompt, undefined);
      assert.equal(store.state.lastTurnCheckpointSaved, true);
      assert.ok(!store.state.startPending);
    }
    assert.equal(rpc.calls.filter(x => x.method === 'account/rateLimits/read').length, 2);
  });
}
test('a critical update during the initial read blocks thread creation despite an older reply', async t => {
  const { c, rpc } = create();
  t.after(() => c.close());
  const request = rpc.request.bind(rpc);
  rpc.request = (method, params) => {
    if (method === 'account/rateLimits/read') {
      rpc.emit('notification', { method: 'account/rateLimits/updated', params: quota(99) });
    }
    return request(method, params);
  };
  await assert.rejects(c.prepare({ goal: 'test' }), /No safe start/);
  assert.equal(c.state.status, 'waiting-for-budget');
  assert.equal(rpc.calls.some(x => x.method === 'thread/start'), false);
});

test('a concurrent update does not mask another pool’s critical poll result or repeat a handoff', async t => {
  const { c, rpc } = create();
  t.after(() => c.close());
  await c.prepare({ goal: 'test' });
  c.state.turnId = 'turn';
  const request = rpc.request.bind(rpc);
  rpc.request = async (method, params) => {
    if (method !== 'account/rateLimits/read') return request(method, params);
    rpc.emit('notification', { method: 'account/rateLimits/updated', params: quota(25) });
    return { rateLimitsByLimitId: { codex: quota(0).rateLimits, other: quota(97).rateLimits } };
  };
  for (let i = 0; i < 2; i++) { await c.poll(); await c.queue; }
  assert.equal(c.pauseRequested, true);
  assert.equal(c.state.limits.windows.find(w => w.key === 'codex/primary').remaining, 75);
  assert.equal(c.state.warnings.length, 1);
  assert.equal(c.state.warnings[0].warnings[0].key, 'other/primary');
  assert.equal(rpc.calls.filter(x => x.method === 'turn/steer').length, 1);
});

test('recovery before active turn removes obsolete pending warnings', async () => {
  const { c, rpc } = create(); rpc.used = 80; await c.prepare({ goal: 'test' });
  assert.equal(c.state.pendingWarnings.length, 1); c.acceptLimits(quota(0), true); assert.equal(c.state.pendingWarnings.length, 0); await c.close();
});
test('checkpoint disk failure stops execution, rather than classifying it as bad model JSON', async () => {
  const { c, rpc, store } = create(); await c.prepare({ goal: 'test' });
  const running = c.run(); await settle();
  store.checkpoint = () => { throw new Error('disk full'); };
  rpc.emit('notification', { method: 'item/completed', params: { threadId: 'thread', item: { type: 'agentMessage', id: 'msg', text: '<soft-landing-checkpoint>{"goal":"test","completed":[],"files":[],"tests":[],"open":[],"uncertain":[],"nextStep":"verify"}</soft-landing-checkpoint>' } } });
  assert.equal((await running).status, 'needs-attention'); assert.equal(rpc.closed, true);
});

function statusWorkspace(t) {
  const cwd = realpathSync(mkdtempSync(join(tmpdir(), 'soft-landing-status-')));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const store = new RunStore(cwd);
  const cli = fileURLToPath(new URL('../src/cli.js', import.meta.url));
  const status = (...args) => JSON.parse(execFileSync(process.execPath,
    [cli, 'status', '--cwd', cwd, ...args], { encoding: 'utf8' }));
  return { cwd, store, status };
}

for (const held of [true, false]) {
  const phase = held ? 'before the first thread' : 'during the final quota check';
  test('resume detects a branch switch ' + phase, async t => {
    const { cwd, store } = statusWorkspace(t);
    const command = gitFixture(t, cwd);
    if (!command) return;
    const git = (...args) => {
      const result = command(...args);
      assert.equal(result.status, 0, result.stderr);
    };
    git('symbolic-ref', 'HEAD', 'refs/heads/base');
    git('-c', 'user.name=Test', '-c', 'user.email=test@example.invalid',
      'commit', '--allow-empty', '--quiet', '-m', 'Initial');

    const first = new FakeRpc();
    const c = reopen(t, { cwd, store, config: validateConfig() }, first);
    if (held) {
      first.used = 95;
      await assert.rejects(c.prepare({ goal: 'edit draft' }), /No safe start/);
      assert.equal(store.load().status, 'waiting-for-budget');
      assert.ok(!store.load().threadId);
    } else await c.prepare({ goal: 'edit draft' });
    await c.close();
    if (held) git('checkout', '-qb', 'another');

    const rpc = new FakeRpc(), notices = [];
    const resumed = reopen(t, c, rpc);
    resumed.on('notice', text => notices.push(text));
    await resumed.prepare({ resume: true });
    const check = holdRequest(rpc, 'account/rateLimits/read');
    const running = resumed.run();
    await check.started;
    if (!held) git('checkout', '-qb', 'another');
    check.reply(quota(0, defaultReset + 3600));
    await settle();
    const input = rpc.calls.find(call => call.method === 'turn/start')?.params.input[0].text;
    complete(rpc);
    const state = await running;
    assert.equal(state.resumeInspection?.head, state.checkpoint.actualState.head);
    assert.notEqual(state.resumeInspection.branchId, state.checkpoint.actualState.branchId);
    assert.match(input, /Git branch changed.*ask before editing/);
    assert.equal(notices.filter(message => message.includes('Git branch changed')).length, 1);
  });
}

function statusAfterTurns(t) {
  const { cwd, store, status } = statusWorkspace(t);
  let turnNumber = 0;
  const completeTurn = async (resume, text) => {
    const rpc = new FakeRpc();
    rpc.turnId = 'turn-' + ++turnNumber;
    const c = new Controller({ cwd, config: validateConfig(), rpc, store });
    try {
      await c.prepare({ goal: 'test', resume });
      const running = c.run();
      await new Promise(resolve => setImmediate(resolve));
      itemEvent(rpc, 'item/completed', { type: 'agentMessage', id: 'msg', text }, rpc.turnId);
      complete(rpc);
      await running;
    } finally { await c.close(); }
    return status('--run', store.id);
  };
  return { store, status, completeTurn };
}

test('a live full turn recovers a missed final checkpoint exactly once and preserves its pre-edit fingerprints', async t => {
  const { cwd, store, status } = statusWorkspace(t);
  const rpc = new FakeRpc();
  const c = reopen(t, { cwd, store, config: validateConfig() }, rpc);
  const saves = [];
  c.on('checkpoint', name => saves.push(name));
  await c.prepare({ goal: 'Review the draft' });
  const running = c.run(); await settle();
  const initial = checkpointMessage('initial', 'Request a review.');
  const final = checkpointMessage('final', 'Verify the receipt. Do not retry.', ['draft.md']);
  const action = { id: 'review', type: 'commandExecution', command: 'request review', status: 'completed' };
  itemEvent(rpc, 'item/completed', initial);
  writeFileSync(join(cwd, 'draft.md'), 'before the pause');
  itemEvent(rpc, 'item/completed', action);
  c.acceptLimits(quota(95)); await c.queue;
  const turn = { id: rpc.turnId, status: 'completed', itemsView: 'full', items: [initial, action, final] };
  rpc.emit('notification', { method: 'turn/completed', params: { threadId: 'thread', turn } });
  assert.equal((await running).status, 'paused');
  assert.equal(saves.length, 2);
  const paused = store.load();
  assert.equal(paused.checkpointFile, saves[1]);
  assert.equal(paused.lastTurnCheckpointSaved, true);
  assert.equal(paused.toolActivitySinceCheckpoint, false);
  assert.equal(status('--run', store.id).nextStep, 'Verify the receipt. Do not retry.');
  await c.close();

  writeFileSync(join(cwd, 'draft.md'), 'manual changes');
  const next = new FakeRpc();
  const resumed = reopen(t, c, next);
  holdRequest(next, 'thread/resume').reply({ thread: { id: 'thread', status: { type: 'idle' }, turns: [turn] } });
  await resumed.prepare({ resume: true });
  assert.equal(store.load().checkpointFile, paused.checkpointFile);
  assert.deepEqual(store.load().checkpoint, paused.checkpoint);
  assert.equal(store.load().needsAttention, null);
  next.turnId = 'continuation';
  const continuation = resumed.run(); await settle();
  const inspection = store.load().resumeInspection;
  assert.notEqual(inspection.files['draft.md'].sha256, paused.checkpoint.actualState.files['draft.md'].sha256);
  complete(next);
  await continuation;
});

test('a repeated completed message preserves the original fingerprint and later tool warning when shared', async t => {
  const { cwd, store } = statusWorkspace(t);
  const rpc = new FakeRpc();
  const c = reopen(t, { cwd, store, config: validateConfig() }, rpc);
  const file = 'café 🪂.md';
  writeFileSync(join(cwd, file), 'original');
  await c.prepare({ goal: 'Review the draft' });
  const running = c.run(); await settle();
  const first = checkpointMessage('draft', 'Request a review.', [file]);
  const action = { id: 'review', type: 'commandExecution', command: 'request review', status: 'completed' };
  itemEvent(rpc, 'item/completed', first);
  const saved = store.load().checkpointFile;
  writeFileSync(join(cwd, file), 'another author edited this');
  itemEvent(rpc, 'item/completed', action);
  itemEvent(rpc, 'item/completed', { ...first });
  const turn = { id: rpc.turnId, status: 'completed', itemsView: 'full', items: [first, action] };
  rpc.emit('notification', { method: 'turn/completed', params: { threadId: 'thread', turn } });
  assert.equal((await running).status, 'turn-completed');
  assert.equal(store.load().checkpointFile, saved);
  const { review } = sharePreview(cwd, store.id);
  assert.equal(review.files[0].status, 'changed');
  assert.match(review.managed.warning, /Tools ran after/);
  const events = readFileSync(join(store.dir, 'events.jsonl'), 'utf8').trim().split('\n').map(JSON.parse);
  assert.equal(events.filter(e => e.type === 'item/completed' && e.data.id === first.id).length, 2);
});

test('a duplicate live receipt does not block recovery of a distinct final checkpoint', async t => {
  const { c, rpc } = create();
  t.after(() => c.close());
  await c.prepare({ goal: 'test' });
  const running = c.run(); await settle();
  const first = checkpointMessage('first'), last = checkpointMessage('last');
  itemEvent(rpc, 'item/completed', first);
  itemEvent(rpc, 'item/completed', first);
  const turn = { id: rpc.turnId, status: 'completed', itemsView: 'full', items: [first, last] };
  rpc.emit('notification', { method: 'turn/completed', params: { threadId: 'thread', turn } });
  const state = await running;
  assert.equal(state.status, 'turn-completed');
  assert.equal(state.checkpoint.goal, 'last');
});

test('conflicting or ambiguous checkpoint receipts cannot replace the last verified observation', async t => {
  const first = checkpointMessage('first');
  const anonymous = { ...first, id: undefined };
  for (const [before, after] of [
    [first, { ...checkpointMessage('different'), id: first.id }],
    [anonymous, anonymous], [anonymous, first], [first, anonymous],
  ]) {
    const { c, rpc, store } = create();
    t.after(() => c.close());
    await c.prepare({ goal: 'test' });
    const running = c.run(); await settle();
    const action = { id: 'edit', type: 'fileChange', status: 'completed' };
    itemEvent(rpc, 'item/completed', before);
    const saved = c.state.checkpoint;
    itemEvent(rpc, 'item/completed', action);
    itemEvent(rpc, 'item/completed', after);
    assert.match(store.state.needsAttention, /Conflicting progress notes/);
    const turn = { id: rpc.turnId, status: 'completed', itemsView: 'full', items: [before, action, after] };
    rpc.emit('notification', { method: 'turn/completed', params: { threadId: 'thread', turn } });
    const state = await running;
    assert.equal(state.status, 'needs-attention');
    assert.equal(state.checkpoint, saved);
    assert.equal(state.toolActivitySinceCheckpoint, true);
  }
});

test('separate completions may repeat the text or omit an ID without losing new checkpoints', async t => {
  const first = checkpointMessage('first');
  for (const next of [{ ...first, id: 'next' }, { ...checkpointMessage('next'), id: undefined }]) {
    const { c, rpc } = create();
    t.after(() => c.close());
    await c.prepare({ goal: 'test' });
    const running = c.run(); await settle();
    itemEvent(rpc, 'item/completed', first);
    const saved = c.state.checkpoint;
    itemEvent(rpc, 'item/completed', { id: first.id, type: 'fileChange', status: 'completed' });
    itemEvent(rpc, 'item/started', { ...next, text: '' });
    itemEvent(rpc, 'item/completed', next);
    complete(rpc);
    const state = await running;
    assert.equal(state.status, 'turn-completed');
    assert.notEqual(state.checkpoint, saved);
    assert.equal(state.toolActivitySinceCheckpoint, false);
  }
});

test('completion ignores an earlier missed checkpoint and never snapshots a repeated live message', async t => {
  for (const itemsView of [undefined, 'full', 'summary']) {
    const { c, rpc, events } = create();
    t.after(() => c.close());
    await c.prepare({ goal: 'test' });
    const running = c.run(); await settle();
    saveCheckpoint(rpc, 'latest');
    const first = c.state.checkpoint;
    const turn = { id: 'turn', status: 'completed', itemsView, items: [checkpointMessage('old'), checkpointMessage('latest')] };
    rpc.emit('notification', { method: 'turn/completed', params: { threadId: 'thread', turn } });
    assert.equal((await running).checkpoint, first);
    assert.equal(c.state.needsAttention, null);
    assert.equal(events.some(e => e.type === 'recovered-checkpoint'), false);
  }
});

test('a full completion cannot retract a checkpoint by reusing its message ID', async t => {
  const saved = checkpointMessage('original');
  const changed = { ...saved, text: 'Request sent. Do not retry.' };
  const other = checkpointMessage(saved.id, 'Retry the request.');
  for (const items of [[changed], [other, saved], [saved, other], [changed, saved], [saved, changed]]) {
    const { c, rpc, events } = create();
    t.after(() => c.close());
    await c.prepare({ goal: 'test' });
    const running = c.run(); await settle();
    itemEvent(rpc, 'item/completed', saved);
    const first = c.state.checkpoint;
    const turn = { id: rpc.turnId, status: 'completed', itemsView: 'full', items };
    rpc.emit('notification', { method: 'turn/completed', params: { threadId: 'thread', turn } });
    const state = await running;
    assert.equal(state.status, 'needs-attention');
    assert.match(state.needsAttention, /save could not be verified/);
    assert.equal(state.checkpoint, first);
    assert.equal(events.some(e => e.type === 'recovered-checkpoint'), false);
  }
});

test('a full history showing only plain text in place of a saved checkpoint prompts review', async t => {
  const { c, rpc } = create();
  t.after(() => c.close());
  await c.prepare({ goal: 'test' });
  const running = c.run(); await settle();
  const saved = checkpointMessage('original');
  itemEvent(rpc, 'item/completed', saved);
  rpc.emit('disconnect', new Error('offline'));
  const interrupted = await running;
  const next = new FakeRpc(), resumed = reopen(t, c, next);
  const turn = { id: rpc.turnId, status: 'interrupted', itemsView: 'full',
    items: [{ ...saved, text: 'Request sent. Do not retry.' }] };
  holdRequest(next, 'thread/resume').reply({ thread: { id: 'thread', status: { type: 'idle' }, turns: [turn] } });
  await resumed.prepare({ resume: true });
  assert.match(resumed.state.needsAttention, /save in Codex history differs/);
  assert.deepEqual(resumed.state.checkpoint, interrupted.checkpoint);
});

test('a late malformed checkpoint preserves the last valid terminal save and marks it stale', async t => {
  const { c, rpc, events } = create();
  t.after(() => c.close());
  await c.prepare({ goal: 'test' });
  const running = c.run(); await settle();
  const valid = checkpointMessage('final');
  const bad = { id: 'bad', type: 'agentMessage', text: '<soft-landing-checkpoint>cut off' };
  const turn = { id: 'turn', status: 'interrupted', items: [checkpointMessage('old'), valid, bad] };
  rpc.emit('notification', { method: 'turn/completed', params: { threadId: 'thread', turn } });
  const state = await running;
  assert.equal(state.status, 'interrupted');
  assert.equal(state.checkpoint.goal, 'final');
  assert.equal(state.invalidCheckpoint, true);
  assert.deepEqual(events.filter(e => e.type === 'recovered-checkpoint').map(e => e.data.itemId), ['final']);
});

test('a streamed malformed attempt cannot hide a missed valid checkpoint at completion or on resume', async t => {
  const first = checkpointMessage('first'), latest = checkpointMessage('latest');
  const bad = { id: 'bad', type: 'agentMessage', text: '<soft-landing-checkpoint>cut off' };
  const turn = { id: 'turn', status: 'completed', itemsView: 'full', items: [first, latest, bad] };
  for (const disconnected of [false, true]) {
    const { c, rpc, events } = create();
    t.after(() => c.close());
    await c.prepare({ goal: 'test' });
    const running = c.run(); await settle();
    itemEvent(rpc, 'item/completed', first);
    itemEvent(rpc, 'item/completed', bad);
    if (disconnected) rpc.emit('disconnect', new Error('offline'));
    else rpc.emit('notification', { method: 'turn/completed', params: { threadId: 'thread', turn } });
    const state = await running;
    assert.equal(state.invalidCheckpoint, true);
    assert.equal(events.filter(e => e.type === 'invalid-checkpoint').length, 1);
    if (!disconnected) {
      assert.equal(state.checkpoint.goal, 'latest');
      assert.deepEqual(events.filter(e => e.type === 'recovered-checkpoint').map(e => e.data.itemId), ['latest']);
    } else {
      const next = new FakeRpc(), resumed = reopen(t, c, next);
      holdRequest(next, 'thread/resume').reply({ thread: { id: 'thread', status: { type: 'idle' }, turns: [turn] } });
      await resumed.prepare({ resume: true });
      assert.equal(resumed.state.checkpoint.goal, 'first');
      assert.match(resumed.state.needsAttention, /save in Codex history differs/);
    }
  }
});

test('a different checkpoint found only on resume warns without attaching later edits to earlier notes', async t => {
  const { cwd, store } = statusWorkspace(t);
  const rpc = new FakeRpc();
  const c = reopen(t, { cwd, store, config: validateConfig() }, rpc);
  await c.prepare({ goal: 'Review the draft' });
  const running = c.run(); await settle();
  const initial = checkpointMessage('initial', 'Run the build', ['draft.md']);
  writeFileSync(join(cwd, 'draft.md'), 'before disconnect');
  itemEvent(rpc, 'item/completed', initial);
  rpc.emit('disconnect', new Error('offline'));
  const interrupted = await running;
  await c.close();
  writeFileSync(join(cwd, 'draft.md'), 'manual changes');
  const next = new FakeRpc();
  next.turnId = 'retry';
  const resumed = reopen(t, c, next);
  const notices = [];
  resumed.on('notice', text => notices.push(text));
  const turn = { id: rpc.turnId, status: 'interrupted', itemsView: 'full',
    items: [initial, checkpointMessage('missed', 'Verify the receipt', ['draft.md'])] };
  holdRequest(next, 'thread/resume').reply({ thread: { id: 'thread', status: { type: 'idle' }, turns: [turn] } });
  await resumed.prepare({ resume: true });
  assert.match(notices.join(' '), /save in Codex history differs/);
  assert.equal(store.load().checkpointFile, interrupted.checkpointFile);
  const retry = resumed.run(); await settle();
  const facts = JSON.parse(next.calls.find(call => call.method === 'turn/start').params.input[0].text.split('\n')[1]);
  assert.match(facts.needsAttention, /save in Codex history differs/);
  assert.deepEqual(facts.checkpoint, interrupted.checkpoint);
  assert.notEqual(facts.inspection.files['draft.md'].sha256, facts.checkpoint.actualState.files['draft.md'].sha256);
  complete(next);
  await retry;
});

test('partial or conflicting completion evidence cannot replace a live checkpoint or clear subsequent tool activity', async t => {
  const earlier = checkpointMessage('earlier'), latest = checkpointMessage('latest');
  const tool = { type: 'fileChange', id: 'edit' };
  const first = checkpointMessage('first');
  for (const [items, itemsView, precursor] of [
    [[earlier, tool, latest], 'summary'], [[earlier, tool, latest], 'notLoaded'],
    [[tool, latest]], [[earlier, latest]], [[earlier, latest, tool]],
    [[earlier, tool, latest, latest]], [[earlier, tool, { ...latest, id: 'earlier' }]],
    [[checkpointMessage('earlier', 'Conflicting text'), tool, latest]],
    [[earlier, first, tool, latest], 'full', first],
  ]) {
    const { c, rpc } = create();
    t.after(() => c.close());
    await c.prepare({ goal: 'test' });
    const running = c.run(); await settle();
    if (precursor) itemEvent(rpc, 'item/completed', precursor);
    itemEvent(rpc, 'item/completed', earlier);
    itemEvent(rpc, 'item/completed', tool);
    const turn = { id: 'turn', status: 'completed', itemsView, items };
    rpc.emit('notification', { method: 'turn/completed', params: { threadId: 'thread', turn } });
    assert.equal((await running).status, 'needs-attention');
    assert.match(c.state.needsAttention, /save could not be verified/);
    assert.equal(c.state.checkpoint.goal, 'earlier');
    assert.equal(c.state.toolActivitySinceCheckpoint, true);
  }
});

test('status reports a missing first agent checkpoint after turn completion', async t => {
  const { completeTurn } = statusAfterTurns(t);
  const initial = await completeTurn(false, 'Ordinary final response.');
  assert.equal(initial.status, 'turn-completed');
  assert.match(initial.checkpointWarning, /No valid progress notes from the agent yet/);
  assert.equal(initial.nextStep, 'Inspect workspace and begin the task.');
});

test('status reports missing turn checkpoints and keeps the last valid checkpoint', async t => {
  const { store, status, completeTurn } = statusAfterTurns(t);
  const checkpoint = nextStep => '<soft-landing-checkpoint>' + JSON.stringify({
    goal: 'test', completed: [], files: [], tests: [], open: [], uncertain: [], nextStep,
  }) + '</soft-landing-checkpoint>';
  const saved = await completeTurn(false, checkpoint('previous next step'));
  assert.equal(saved.checkpointWarning, undefined);
  assert.equal(saved.nextStep, 'previous next step');

  const missing = await completeTurn(true, '<soft-landing-checkpoint>{}</soft-landing-checkpoint>');
  assert.equal(missing.status, 'turn-completed');
  assert.match(missing.checkpointWarning, /The last turn has no new valid save/);
  assert.equal(missing.checkpoint, saved.checkpoint);
  assert.equal(missing.nextStep, saved.nextStep);
  assert.ok(existsSync(join(store.dir, saved.checkpoint)));
  assert.deepEqual(status(), missing);

  const updated = await completeTurn(true, checkpoint('updated next step'));
  assert.equal(updated.checkpointWarning, undefined);
  assert.notEqual(updated.checkpoint, saved.checkpoint);
  assert.equal(updated.nextStep, 'updated next step');
});

test('a failed handoff save keeps an earlier same-turn checkpoint visibly stale until a new save', async t => {
  for (const failure of ['journal', 'checkpoint', 'state']) {
    const { cwd, store, status } = statusWorkspace(t);
    const rpc = new FakeRpc();
    const c = reopen(t, { cwd, store, config: validateConfig() }, rpc);
    await c.prepare({ goal: 'Review the draft.' });
    const running = c.run(); await settle();
    const first = checkpointMessage('draft', 'Request approval.');
    itemEvent(rpc, 'item/completed', first);
    await c.pause();
    const previous = store.load().checkpointFile;
    const method = { journal: 'event', checkpoint: 'checkpoint', state: 'save' }[failure];
    const original = store[method];
    store[method] = () => {
      store[method] = original;
      throw new Error('Storage unavailable');
    };
    itemEvent(rpc, 'item/completed', checkpointMessage('final', 'Approval already received. Do not retry.'));
    assert.equal((await running).status, 'needs-attention');
    await c.close();
    assert.equal(store.load().checkpointFile, previous);
    assert.match(status('--run', store.id).checkpointWarning, /newer save failed/i);
    assert.match(taskPreview(store.load()), /Saved step +Request approval/);
    assert.match(sharePreview(cwd, store.id).review.managed.warning, /newer save failed/i);

    // Codex may also have lost the latest message. Full history alone
    // cannot make the earlier checkpoint current in that case.
    const next = new FakeRpc();
    next.turnId = 'retry';
    const resumed = reopen(t, c, next);
    const turn = { id: 'turn', status: 'interrupted', itemsView: 'full', items: [first] };
    holdRequest(next, 'thread/resume').reply({ thread: { id: 'thread', status: { type: 'idle' }, turns: [turn] } });
    await resumed.prepare({ resume: true });
    const retry = resumed.run(); await settle();
    const input = next.calls.find(call => call.method === 'turn/start').params.input[0].text;
    assert.match(input, /newer save failed/i);
    assert.equal(JSON.parse(input.split('\n')[1]).checkpointSaveFailed, true);
    saveCheckpoint(next, 'verified');
    complete(next);
    await retry;
    assert.equal(status('--run', store.id).checkpointWarning, undefined);
  }
});

test('a later invalid handoff keeps the previous save but marks it stale through resume', async t => {
  const { cwd, store, status } = statusWorkspace(t);
  const begin = async id => {
    const rpc = new FakeRpc();
    rpc.turnId = id;
    const c = new Controller({ cwd, config: validateConfig(), rpc, store });
    t.after(() => c.close());
    await c.prepare({ goal: 'Review', resume: id !== 'first' });
    const running = c.run(); await settle();
    return { c, rpc, running };
  };
  const first = await begin('first');
  await first.c.pause();
  const valid = '<soft-landing-checkpoint>' + JSON.stringify({
    goal: 'Draft', completed: [], files: [], tests: ['Read </soft-landing-checkpoint>'], open: [], uncertain: [], nextStep: 'Check the title.',
  }) + '</soft-landing-checkpoint>';
  const invalid = '<soft-landing-checkpoint>broken</soft-landing-checkpoint>';
  const message = (rpc, text) => itemEvent(rpc, 'item/completed', { type: 'agentMessage', id: 'step', text }, rpc.turnId);
  message(first.rpc, valid + invalid);
  complete(first.rpc);
  const paused = await first.running;
  assert.equal(paused.status, 'paused');
  assert.equal(paused.lastTurnCheckpointSaved, true);
  assert.equal(store.load().invalidCheckpoint, true);
  assert.equal(paused.checkpoint.nextStep, 'Check the title.');
  assert.match(status('--run', store.id).checkpointWarning, /latest save was invalid/);
  await first.c.close();

  const next = await begin('second');
  const input = next.rpc.calls.find(call => call.method === 'turn/start').params.input[0].text;
  assert.match(input, /newer save was invalid/);
  assert.equal(JSON.parse(input.split('\n')[1]).invalidCheckpoint, true);
  message(next.rpc, invalid + valid);
  complete(next.rpc);
  assert.equal((await next.running).invalidCheckpoint, false);
  assert.equal(status('--run', store.id).checkpointWarning, undefined);
});

test('status preserves a legacy checkpoint without inferring a missing checkpoint', t => {
  const { cwd, store, status } = statusWorkspace(t);
  const state = { version: 1, id: store.id, cwd, status: 'turn-completed', lastTurnId: 'old-turn' };
  store.checkpoint({ goal: 'legacy', files: [], nextStep: 'legacy next step' }, state);
  const saved = status();
  assert.equal(saved.status, 'turn-completed');
  assert.equal(saved.checkpoint, state.checkpointFile);
  assert.equal(saved.nextStep, 'legacy next step');
  assert.equal(saved.checkpointWarning, undefined);
});

test('grace deadline interrupts a still-running turn without another model call', async t => {
  mockTimers(t, { apis: ['setTimeout'] });
  const { c, rpc } = create({ graceSeconds: 10 }); await c.prepare({ goal: 'test' }); c.state.turnId = 'turn';
  c.acceptLimits(quota(95)); await c.queue;
  t.mock.timers.tick(10000); await Promise.resolve();
  assert.ok(rpc.calls.some(x => x.method === 'turn/interrupt'));
  assert.equal(rpc.calls.some(x => x.method === 'turn/start'), false); await c.close();
});
test('resume waits for an explicit run before inspecting state and carrying uncertain tools', async () => {
  const { c, store } = create(); await c.prepare({ goal: 'original objective' });
  c.state.tools.cmd = { status: 'outcome-unknown', command: 'side effect' }; c.state.status = 'paused'; c.persist(); await c.close();
  const rpc = new FakeRpc(), resumed = new Controller({ cwd: process.cwd(), config: validateConfig(), rpc, store });
  await resumed.prepare({ resume: true });
  assert.equal(rpc.calls.some(x => x.method === 'turn/start'), false);
  const run = resumed.run({ resumePrompt: '' }); await new Promise(resolve => setImmediate(resolve));
  assert.ok(resumed.state.resumeInspection.at);
  const input = rpc.calls.find(x => x.method === 'turn/start').params.input[0].text;
  assert.match(input, /original objective/); assert.match(input, /outcome-unknown/); assert.match(input, /First verify the actual state/);
  rpc.emit('notification', { method: 'turn/completed', params: { threadId: 'thread', turn: { id: 'turn', status: 'completed' } } }); await run; await resumed.close();
});
test('a login timeout preserves only the local instruction while a refused login leaves the task alone', async t => {
  const { c, rpc, store } = create();
  t.after(() => c.close());
  store.save({ ...c.state, status: 'running', threadId: 'thread', turnId: 'old', pendingResumePrompt: 'Keep my edits.' });
  const original = store.load();
  const login = holdRequest(rpc, 'account/read');
  const preparing = c.prepare({ resume: true, resumePrompt: 'Keep the title.' });
  await login.started;
  login.reject(Object.assign(new Error('timed out'), { uncertain: true }));
  await assert.rejects(preparing, /timed out/);
  assert.deepEqual(store.state, { ...original, updatedAt: store.state.updatedAt,
    pendingResumePrompt: 'Keep my edits.\n\nKeep the title.', pendingGuidanceStart: original.pendingResumePrompt.length + 2 });
  await c.close();
  const saved = store.load();
  const next = new FakeRpc();
  next.auth = 'apiKey';
  await assert.rejects(reopen(t, c, next).prepare({ resume: true, resumePrompt: 'Private instruction.' }));
  assert.deepEqual(store.state, saved);
});

test('an unsolicited request cannot commit a resume draft before sign-in or start work after rejection', async t => {
  for (const account of [null, { type: 'chatgpt' }]) {
    const { c, rpc, store, events } = create();
    t.after(() => c.close());
    store.save({ ...c.state, goal: 'Submit the draft.', status: 'waiting-for-budget', pendingResumePrompt: 'Keep my edits.' });
    const before = store.load();
    const login = holdRequest(rpc, 'account/read');
    const rejected = [];
    rpc.reject = id => rejected.push(id);
    const preparing = c.prepare({ resume: true, resumePrompt: 'Do not submit again.' });
    await login.started;
    rpc.emit('request', { id: 'auth', method: 'account/chatgptAuthTokens/refresh' });
    assert.deepEqual(rejected, ['auth']);
    assert.deepEqual(store.load(), before);
    assert.deepEqual(events, []);
    login.reply({ account });
    await assert.rejects(preparing, account ? /Unsupported server request/ : /ChatGPT login required/);
    rpc.emit('disconnect', new Error('closed after response'));
    if (account) {
      assert.match(store.state.needsAttention, /Unsupported server request/);
      assert.match(store.state.pendingResumePrompt, /Do not submit again/);
    } else {
      assert.deepEqual(store.load(), before);
      assert.deepEqual(events, []);
    }
    assert.ok(!rpc.calls.some(call => call.method.startsWith('thread/') || call.method.startsWith('turn/')));
  }
});

test('a failed quota read preserves guidance and a long uncertain command stays available offline', async t => {
  const { c, rpc, store } = create();
  const command = 'inspect ' + 'x'.repeat(8000);
  store.save({ ...c.state, status: 'paused', threadId: 'thread',
    tools: { check: { command, status: 'outcome-unknown' } } });
  rpc.outage = true;
  await assert.rejects(c.prepare({ resume: true, resumePrompt: 'Keep both files.' }), /offline/);
  assert.equal(store.state.pendingResumePrompt, 'Keep both files.');
  await c.close();
  const next = new FakeRpc();
  const resumed = reopen(t, c, next);
  await resumed.prepare({ resume: true });
  const running = resumed.run();
  await settle();
  const prompt = next.calls.find(x => x.method === 'turn/start').params.input[0].text;
  const { check } = JSON.parse(prompt.split('\n')[1]).uncertainTools;
  assert.equal(check.commandTruncated, true);
  assert.equal(check.command, command.slice(0, 2000));
  assert.equal(store.state.tools.check.command, command);
  assert.match(prompt, /User continuation: Keep both files\./);
  complete(next);
  await running;
});
test('declining resume preflight preserves recovery facts for the next continuation', async t => {
  const { c, rpc, store } = create();
  await c.prepare({ goal: 'test' });
  const running = c.run(); await settle();
  saveCheckpoint(rpc, 'initial');
  itemEvent(rpc, 'item/started', { id: 'receipt', type: 'commandExecution' });
  rpc.steerError = new Error('steer rejected');
  await c.pause();
  complete(rpc);
  const previous = await running;
  assert.equal(previous.status, 'needs-attention');
  await c.close();
  for (const blocked of [true, false]) {
    const next = new FakeRpc();
    next.turnId = 'retry';
    const resumed = reopen(t, c, next);
    await resumed.prepare({ resume: true });
    if (blocked) {
      next.used = 95;
      await assert.rejects(resumed.run(), /before turn start/);
      assert.equal(next.calls.some(x => x.method === 'turn/start'), false);
      await resumed.close();
      continue;
    }
    const run = resumed.run(); await settle();
    const prompt = next.calls.find(x => x.method === 'turn/start').params.input[0].text;
    const facts = JSON.parse(prompt.split('\n')[1]);
    assert.equal(facts.lastTurnCheckpointSaved, true);
    assert.equal(facts.toolActivitySinceCheckpoint, true);
    assert.equal(facts.needsAttention, previous.needsAttention);
    assert.equal(facts.uncertainTools.receipt.status, 'outcome-unknown');
    saveCheckpoint(next, 'verified');
    complete(next);
    assert.equal((await run).status, 'turn-completed');
    assert.equal(store.state.toolActivitySinceCheckpoint, false);
  }
});
test('active saved thread cannot be resumed into another turn', async () => {
  const { c, store } = create(); await c.prepare({ goal: 'test' }); await c.close();
  const rpc = new FakeRpc(); rpc.resumeStatus = 'active';
  const resumed = new Controller({ cwd: process.cwd(), config: validateConfig(), rpc, store });
  await assert.rejects(resumed.prepare({ resume: true }), /still active/); assert.equal(rpc.calls.some(x => x.method === 'turn/start'), false); await resumed.close();
});
test('a run blocked before thread creation can be resumed after quota recovery', async () => {
  const { c, rpc, store } = create(); rpc.used = 99; await assert.rejects(c.prepare({ goal: 'test' })); await c.close();
  const nextRpc = new FakeRpc(), resumed = new Controller({ cwd: process.cwd(), config: validateConfig(), rpc: nextRpc, store });
  await resumed.prepare({ resume: true }); assert.equal(resumed.state.threadId, 'thread'); assert.equal(resumed.state.goal, 'test'); await resumed.close();
});

test('a disconnect after an explicit turn rejection leaves the instruction pending', async t => {
  const { c, rpc, store } = create();
  t.after(() => c.close());
  store.save({ ...c.state, status: 'paused', threadId: 'thread', lastTurnId: 'old', lastTurnCheckpointSaved: true });
  await c.prepare({ resume: true, resumePrompt: 'Keep my edits.' });
  const start = holdRequest(rpc, 'turn/start');
  const running = c.run();
  await start.started;
  start.reject(Object.assign(new Error('refused'), { code: -32602 }));
  rpc.emit('disconnect', new Error('lost connection'));
  await running;
  assert.equal(store.state.error, 'lost connection');
  assert.equal(store.state.pendingResumePrompt, 'Keep my edits.');
  assert.equal(store.state.unconfirmedResumePrompt, undefined);
  assert.equal(store.state.startPending, undefined);
  assert.equal(store.state.lastTurnCheckpointSaved, true);
});

test('a budget hold cannot turn a damaged continuation into a new thread', async t => {
  for (const history of [{ threadId: '  ' }, { lastTurnId: 'previous' }, { startPending: true },
    { checkpoint: { source: 'agent' } }, { lastTurnCheckpointSaved: false }, { tools: { check: { status: 'completed' } } }]) {
    const { c, rpc, store } = create();
    t.after(() => c.close());
    store.save({ ...c.state, status: 'waiting-for-budget', goal: 'Save the draft.', ...history });
    const before = structuredClone(store.state);
    await assert.rejects(c.prepare({ resume: true }), /saved thread ID is missing/);
    assert.deepEqual(rpc.calls, []);
    assert.deepEqual(store.state, before);
  }
});

test('a start reply that reuses a saved or historical turn cannot leave a continuation hanging', async t => {
  for (const id of ['previous', 'manual', ' ']) {
    const { c, rpc, store } = create();
    t.after(() => c.close());
    store.save({ ...c.state, status: 'paused', threadId: 'thread', lastTurnId: 'previous' });
    const history = holdRequest(rpc, 'thread/resume');
    const preparing = c.prepare({ resume: true });
    await history.started;
    history.reply({ thread: { id: 'thread', status: { type: 'idle' }, turns: [{ id: 'manual' }] } });
    await preparing;
    const start = holdRequest(rpc, 'turn/start');
    const running = c.run();
    await start.started;
    complete(rpc, id);
    start.reply({ turn: { id } });
    await settle();
    assert.equal(store.state.status, 'needs-attention');
    assert.match((await running).error, /unexpected turn ID/);
    assert.equal(store.state.lastTurnId, 'previous');
    assert.equal(store.state.startPending, true);
    assert.equal(rpc.closed, true);
  }
});

test('resume rearms a critical handoff in the same quota window without repeating warnings', async t => {
  const resetsAt = 5000;
  const now = () => 1000000;
  const { c, rpc, store } = create();
  c.now = now;
  rpc.resetsAt = resetsAt;
  rpc.used = 90;
  await assert.rejects(c.prepare({ goal: 'test' }), /No safe start/);
  assert.equal(store.state.status, 'waiting-for-budget');
  assert.equal(rpc.calls.some(x => ['thread/start', 'turn/start'].includes(x.method)), false);
  await c.close();

  const nextRpc = new FakeRpc();
  nextRpc.resetsAt = resetsAt;
  nextRpc.used = 85;
  const resumed = new Controller({ cwd: process.cwd(), config: validateConfig(), rpc: nextRpc, store, now });
  t.after(() => resumed.close());
  await resumed.prepare({ resume: true });
  const running = resumed.run({ resumePrompt: '' });
  await new Promise(resolve => setImmediate(resolve));
  await resumed.queue;

  const steerCalls = () => nextRpc.calls.filter(x => x.method === 'turn/steer');
  const reportQuota = async used => {
    nextRpc.emit('notification', { method: 'account/rateLimits/updated', params: quota(used, resetsAt) });
    await resumed.queue;
  };
  assert.equal(resumed.state.status, 'running');
  assert.equal(resumed.state.limits.windows[0].remaining, 15);
  await reportQuota(85);
  assert.equal(steerCalls().length, 1, 'a blocked start never warned the agent');
  assert.match(steerCalls()[0].params.input[0].text, /^SOFT LANDING WARNING:/);

  await reportQuota(90);
  assert.equal(steerCalls().length, 2, 'first critical reading after resume requests one handoff');
  assert.equal(steerCalls()[1].params.expectedTurnId, resumed.state.turnId);
  assert.match(steerCalls()[1].params.input[0].text, /^SOFT LANDING HANDOFF:/);
  await reportQuota(90);
  assert.equal(steerCalls().length, 2, 'repeated critical reading does not request another handoff');
  nextRpc.emit('notification', { method: 'turn/completed', params: { threadId: 'thread', turn: { id: 'turn', status: 'completed' } } });
  assert.equal((await running).status, 'paused');
});

test('queued warning is reevaluated before delivery after the day rolls over without a new read', async t => {
  const monday = Date.parse('2026-12-28T22:59:59Z');
  for (const [tuesday, expected] of [
    [{ warningRemaining: 23, handoffRemaining: 15 }, null],
    [{ warningRemaining: 35, handoffRemaining: 25 }, 'handoff'],
  ]) {
    const { c, rpc } = create({ weekdayThresholds: { timeZone: 'Europe/Berlin', days: {
      mon: { warningRemaining: 30, handoffRemaining: 15 }, tue: tuesday,
    } } });
    t.after(() => c.close());
    c.now = () => monday;
    rpc.used = 75;
    rpc.resetsAt = monday / 1000 + 3600;
    await c.prepare({ goal: 'test' });
    await c.queue;
    assert.deepEqual(c.state.pendingWarnings.map(w => w.severity), ['warning']);

    const start = holdRequest(rpc, 'turn/start');
    const running = c.run();
    await start.started;
    c.now = () => monday + 1000;
    c.onNotification({ method: 'turn/started', params: { threadId: 'thread', turn: { id: 'turn' } } });
    start.reply({ turn: { id: 'turn' } });
    await settle(); // The response identifies the turn that can receive the warning.
    await c.queue;
    const steers = rpc.calls.filter(call => call.method === 'turn/steer');
    assert.equal(rpc.calls.filter(call => call.method === 'account/rateLimits/read').length, 2);
    assert.deepEqual(c.state.pendingWarnings, []);
    if (expected) {
      assert.equal(steers.length, 1);
      assert.deepEqual(c.state.warnings[0].warnings.map(w => w.severity), [expected]);
      assert.equal(c.pauseRequested, true);
    } else {
      assert.equal(steers.length, 0);
      assert.equal(c.monitor.saved().sent['codex/primary'], undefined, 'an undelivered warning does not suppress later warnings');
    }
    complete(rpc);
    await running;
  }
});

test('a failed poll still applies the current profile to the existing fresh measurement', async t => {
  const monday = Date.parse('2027-03-29T21:59:59Z');
  const { c, rpc } = create({ weekdayThresholds: { timeZone: 'Europe/Berlin', days: {
    tue: { warningRemaining: 35, handoffRemaining: 25 },
  } } });
  t.after(() => c.close());
  c.now = () => monday;
  rpc.used = 75;
  rpc.resetsAt = monday / 1000 + 3600;
  await c.prepare({ goal: 'test' });
  assert.equal(c.state.pendingWarnings.length, 0);
  c.state.turnId = 'turn';
  c.now = () => monday + 1000;
  rpc.outage = true;
  await c.poll();
  await c.queue;
  assert.equal(c.state.limits.windows[0].at, monday);
  assert.equal(c.state.limits.canStart, false);
  assert.equal(c.state.warnings[0].warnings[0].severity, 'handoff');
});

test('ordinary usage denial during active polling requests one handoff despite healthy windows', async t => {
  const { c, rpc } = create();
  t.after(() => c.close());
  await c.prepare({ goal: 'test' });
  c.state.turnId = 'turn';
  const request = rpc.request.bind(rpc);
  rpc.request = (method, params) => method === 'account/rateLimits/read'
    ? { ...quota(5), ordinaryUsageAllowed: false } : request(method, params);
  for (let i = 0; i < 2; i++) { await c.poll(); await c.queue; }
  assert.equal(c.pauseRequested, true);
  assert.equal(rpc.calls.filter(call => call.method === 'turn/steer').length, 1);
});

for (const disconnect of [false, true]) {
  test('an overlapping denial survives a quota ' + (disconnect ? 'disconnect' : 'error') + ' and a new controller', async t => {
    const { c, rpc, store } = create();
    t.after(() => c.close());
    const read = holdRequest(rpc, 'account/rateLimits/read');
    const preparing = c.prepare({ goal: 'test' });
    await read.started;
    rpc.emit('notification', { method: 'account/rateLimits/updated', params: { ...quota(1), ordinaryUsageAllowed: false } });
    read.reject(new Error('offline'));
    if (disconnect) rpc.emit('disconnect', new Error('offline'));
    await assert.rejects(preparing, /offline/);
    assert.equal(store.state.monitor.ordinaryUsageBlocked, true);
    assert.equal(store.state.limits, undefined);
    assert.equal(rpc.calls.some(call => call.method === 'thread/start'), false);
    await c.close();
    const next = new FakeRpc();
    const resumed = reopen(t, c, next);
    await assert.rejects(resumed.prepare({ resume: true }), /No safe start/);
    assert.equal(next.calls.some(call => call.method === 'thread/start'), false);
  });
}

test('a transient state write failure cannot erase a denial and new guidance during a failed quota read', async t => {
  for (const disconnect of [false, true]) {
    const { cwd, store } = statusWorkspace(t);
    const rpc = new FakeRpc();
    const c = reopen(t, { cwd, store, config: validateConfig() }, rpc);
    store.save({ ...c.state, status: 'paused', threadId: 'thread', pendingResumePrompt: 'Record a ticket.' });
    const read = holdRequest(rpc, 'account/rateLimits/read');
    const preparing = c.prepare({ resume: true, resumePrompt: 'Do not record any ticket. Read only.' });
    await read.started;
    const save = store.save;
    store.save = () => {
      store.save = save;
      throw Object.assign(new Error('State unavailable'), { code: 'EIO' });
    };
    rpc.emit('notification', { method: 'account/rateLimits/updated', params: { ordinaryUsageAllowed: false } });
    read.reject(new Error('offline'));
    if (disconnect) rpc.emit('disconnect', new Error('offline'));
    await assert.rejects(preparing, /offline/);
    await c.close();
    assert.equal(store.load().monitor.ordinaryUsageBlocked, true);
    assert.equal(store.load().pendingResumePrompt, 'Record a ticket.\n\nDo not record any ticket. Read only.');
    const next = new FakeRpc();
    await assert.rejects(reopen(t, c, next).prepare({ resume: true }), /No safe start/);
    assert.equal(next.calls.some(call => call.method.startsWith('thread/')), false);
  }
});

test('a persistent state write failure during disconnect warns without retrying server calls', async t => {
  const { c, rpc, store } = create();
  t.after(() => c.close());
  const notices = [];
  c.on('notice', text => notices.push(text));
  await c.prepare({ goal: 'Review the draft.' });
  const running = c.run(); await settle();
  const calls = rpc.calls.length;
  let writes = 0;
  store.save = () => { writes++; throw new Error('Storage unavailable'); };
  rpc.emit('disconnect', new Error('offline'));
  assert.equal((await running).status, 'needs-attention');
  assert.equal(writes, 2);
  assert.match(notices.join(' '), /latest state was not saved.*Storage unavailable/);
  assert.equal(rpc.calls.length, calls);
  assert.equal(rpc.closed, true);
});

for (const stage of ['initial', 'scoped', 'poll', 'failed turn']) {
  test(stage + ' denial survives a stop in the same server batch and a manual retry', async t => {
    const { c, rpc, store } = create();
    t.after(() => c.close());
    rpc.initialize = async () => ({ userAgent: 'fixture/0.180.0' });
    if (stage !== 'initial') await c.prepare({ goal: 'test' });
    const running = ['poll', 'failed turn'].includes(stage) && c.run();
    if (running) await settle();
    const read = holdRequest(rpc, 'account/rateLimits/read');
    const attempt = running ? c.poll() : stage === 'initial' ? c.prepare({ goal: 'test' }) : c.run();
    await read.started;
    // The stdio parser emits the notification before the reply's await resumes.
    if (stage === 'failed turn') complete(rpc, 'turn', 'failed');
    read.reply({ ...quota(1), ordinaryUsageAllowed: false });
    if (running) {
      if (stage === 'poll') complete(rpc);
      assert.equal((await running).status, stage === 'poll' ? 'turn-completed' : 'failed');
      assert.equal(store.state.monitor.ordinaryUsageBlocked, true);
      await attempt;
    } else {
      rpc.emit('notification', { method: 'account/updated', params: { authMode: 'apikey' } });
      await assert.rejects(attempt, /ChatGPT billing/);
      assert.equal(rpc.calls.some(call => call.method === 'turn/start'), false);
    }
    assert.equal(store.state.monitor.ordinaryUsageBlocked, true);
    await c.close();
    const next = new FakeRpc();
    const resumed = reopen(t, c, next);
    await assert.rejects(resumed.prepare({ resume: true }), /No safe start/);
    assert.equal(next.calls.some(call => call.method.startsWith('thread/')), false);
  });
}

test('a billing change cannot hide a denial buffered behind it during the first quota read', async t => {
  const { c, rpc, store } = create();
  t.after(() => c.close());
  const read = holdRequest(rpc, 'account/rateLimits/read');
  const attempt = c.prepare({ goal: 'test' });
  await read.started;
  rpc.emit('notification', { method: 'account/updated', params: { authMode: 'apikey' } });
  rpc.emit('notification', { method: 'account/rateLimits/updated', params: { ordinaryUsageAllowed: false } });
  read.reply(quota(1));
  await assert.rejects(attempt, /ChatGPT billing/);
  assert.equal(store.state.monitor.ordinaryUsageBlocked, true);
  assert.equal(rpc.calls.some(call => call.method.startsWith('thread/')), false);
});

test('a late denial event takes precedence over an overlapping poll until the controller closes', async t => {
  const { c, rpc, store } = create();
  t.after(() => c.close());
  await c.prepare({ goal: 'test' });
  const running = c.run(); await settle();
  const read = holdRequest(rpc, 'account/rateLimits/read');
  const poll = c.poll();
  await read.started;
  complete(rpc);
  rpc.emit('notification', { method: 'account/rateLimits/updated', params: { ordinaryUsageAllowed: false } });
  read.reply({ ...quota(1), ordinaryUsageAllowed: true });
  assert.equal((await running).status, 'turn-completed');
  await poll;
  assert.equal(store.state.monitor.ordinaryUsageBlocked, true);
  assert.equal(rpc.calls.some(call => call.method === 'turn/steer'), false);
  await c.close();
  const saved = t.mock.method(store, 'save');
  c.monitor.ordinaryUsageBlocked = false;
  rpc.emit('notification', { method: 'account/rateLimits/updated', params: { ordinaryUsageAllowed: false } });
  assert.equal(saved.mock.callCount(), 0);
});

for (const failed of [false, true]) {
  test('denial save failure after a ' + (failed ? 'failed' : 'completed') + ' turn is surfaced before release', async t => {
    const { c, rpc, store } = create();
    t.after(() => c.close());
    await c.prepare({ goal: 'test' });
    const running = c.run(); await settle();
    const read = holdRequest(rpc, 'account/rateLimits/read');
    const poll = c.poll();
    await read.started;
    if (failed) rpc.emit('notification', { method: 'turn/completed', params: {
      threadId: 'thread', turn: { id: 'turn', status: 'failed', error: { message: 'task failed' } },
    } });
    else complete(rpc);
    const save = store.save;
    store.save = () => { store.save = save; throw new Error('denial save failed'); };
    read.reply({ ...quota(1), ordinaryUsageAllowed: false });
    const state = await running;
    assert.equal(state.status, 'needs-attention');
    assert.equal(store.state.error, failed ? 'task failed' : 'denial save failed');
    assert.equal(store.state.monitor.ordinaryUsageBlocked, true);
    await poll;
  });
}

test('a failed workspace check cannot bind a newly reported login to someone else’s task', async t => {
  const { c, rpc, store } = create();
  t.after(() => c.close());
  holdRequest(rpc, 'account/rateLimits/read').reply({ ...quota(1), accountId: 'original', ordinaryUsageAllowed: false });
  await assert.rejects(c.prepare({ goal: 'test' }), /No safe start/);
  await c.close();
  const original = store.state.quotaOwner;
  assert.ok(original);
  for (const userId of ['other', 'owner']) {
    const next = new FakeRpc();
    const resumed = reopen(t, c, next);
    holdRequest(next, 'account/read').reply({ account: { type: 'chatgpt' }, userId });
    if (userId === 'other') {
      next.outage = true;
      await assert.rejects(resumed.prepare({ resume: true }), /offline/);
      assert.equal(store.state.loginOwner, undefined);
      assert.equal(store.state.monitor.ordinaryUsageBlocked, true);
    } else {
      holdRequest(next, 'account/rateLimits/read').reply({ ...quota(1), accountId: 'original', ordinaryUsageAllowed: true });
      await resumed.prepare({ resume: true });
      assert.ok(store.state.loginOwner);
      assert.equal(store.state.threadId, 'thread');
    }
    assert.equal(store.state.quotaOwner, original);
    await resumed.close();
  }
});

test('a first login stays bound when quota is unavailable before thread creation', async t => {
  const { c, rpc, store } = create();
  t.after(() => c.close());
  const login = holdRequest(rpc, 'account/read');
  const read = holdRequest(rpc, 'account/rateLimits/read');
  const preparing = c.prepare({ goal: 'test' });
  login.reply({ account: { type: 'chatgpt' }, userId: 'original-user' });
  await read.started;
  assert.ok(store.state.loginOwner);
  read.reject(new Error('offline'));
  await assert.rejects(preparing, /offline/);
  const saved = structuredClone(store.state);
  await c.close();
  const next = new FakeRpc();
  const other = holdRequest(next, 'account/read');
  const resumed = reopen(t, c, next);
  other.reply({ account: { type: 'chatgpt' }, userId: 'different-user' });
  await assert.rejects(resumed.prepare({ resume: true, resumePrompt: 'Private instruction.' }), /original ChatGPT account/);
  assert.deepEqual(next.calls.map(call => call.method), ['account/read']);
  assert.deepEqual(store.state, saved);
});

test('a different billing account on the scoped read or an active poll stops the task', async t => {
  for (const stage of ['start', 'poll']) {
    const { c, rpc, store } = create();
    t.after(() => c.close());
    rpc.initialize = async () => ({ userAgent: 'fixture/0.178.0' });
    const request = rpc.request.bind(rpc);
    let accountId = 'original-private';
    rpc.request = async (method, params) => method === 'account/rateLimits/read'
      ? { ...quota(10), accountId } : request(method, params);
    await c.prepare({ goal: 'test' });
    const original = store.state.quotaOwner;
    if (stage === 'start') {
      accountId = 'other-private';
      await assert.rejects(c.run(), /original ChatGPT account/);
      assert.equal(rpc.calls.some(call => call.method === 'turn/start'), false);
    } else {
      const running = c.run();
      await settle();
      accountId = 'other-private';
      await c.poll();
      await running;
    }
    assert.equal(rpc.closed, true);
    assert.equal(store.state.status, 'needs-attention');
    assert.equal(store.state.quotaOwner, original);
    assert.doesNotMatch(JSON.stringify(store.state), /original-private|other-private/);
  }
});

test('a successful default check cannot hide a failed provider check after a hold', async t => {
  const { c, rpc, store } = create();
  rpc.initialize = async () => ({ userAgent: 'fixture/0.180.0' });
  await c.prepare({ goal: 'Verify the draft' });
  rpc.used = 96;
  await assert.rejects(c.run(), /before turn start/);
  assert.equal(store.state.status, 'waiting-for-budget');
  await c.close();
  const next = new FakeRpc();
  next.initialize = rpc.initialize;
  const resumed = reopen(t, c, next);
  await resumed.prepare({ resume: true, resumePrompt: 'Keep my edits.' });
  next.outage = true;
  await assert.rejects(resumed.run(), /offline/);
  assert.equal(next.calls.at(-1).params.threadId, 'thread');
  assert.equal(next.calls.some(({ method }) => method === 'turn/start'), false);
  assert.equal(store.state.status, 'needs-attention');
  assert.equal(store.state.error, 'offline');
  assert.equal(store.state.pendingResumePrompt, 'Keep my edits.');
});

test('only loaded threads use provider-specific reads, including after resume and on poll failure', async t => {
  const { c, rpc, store } = create();
  rpc.initialize = async () => ({ userAgent: 'codex_soft_landing/0.180.0 (fixture)' });
  await c.prepare({ goal: 'test' });
  await c.poll();
  await c.close();
  const next = new FakeRpc();
  next.initialize = rpc.initialize;
  const resumed = reopen(t, c, next);
  await resumed.prepare({ resume: true });
  const running = resumed.run({ resumePrompt: '' });
  await new Promise(resolve => setImmediate(resolve));
  next.outage = true;
  await resumed.poll();
  next.emit('notification', { method: 'turn/completed', params: { threadId: 'thread', turn: { id: 'turn', status: 'completed' } } });
  await running;
  const reads = server => server.calls.filter(x => x.method === 'account/rateLimits/read').map(x => x.params?.threadId);
  assert.deepEqual(reads(rpc), [undefined, 'thread']);
  assert.deepEqual(reads(next), [undefined, 'thread', 'thread']);
  assert.equal(next.calls.filter(x => x.method === 'turn/start').length, 1);
});

test('thread quota selection uses the app-server version, including desktop product names', async t => {
  for (const [userAgent, scoped] of [
    ['Codex Desktop/0.178.0 (Mac OS; arm64) dumb (codex_soft_landing; 0.2.0)', true],
    ['codex_soft_landing/0.175.0', true],
    ['codex_soft_landing/0.174.0 (fixture)', false],
    ['codex_soft_landing/0.153.4 (fixture)', false],
    ['unknown/preview (client/1.0.0)', false],
  ]) {
    const { c, rpc } = create();
    t.after(() => c.close());
    rpc.initialize = async () => ({ userAgent });
    await c.prepare({ goal: 'test' });
    await c.poll();
    const reads = rpc.calls.filter(x => x.method === 'account/rateLimits/read');
    assert.deepEqual(reads.map(x => x.params), [
      undefined, scoped ? { threadId: 'thread', excludeResetCreditDetails: true } : undefined,
    ], userAgent);
  }
});

test('pause during thread creation preserves its ID and starts no turn, including on the next launch', async t => {
  const { c, rpc, store } = create();
  t.after(() => c.close());
  const start = holdRequest(rpc, 'thread/start');
  const preparing = c.prepare({ goal: 'test' });
  await start.started;
  await c.pause();
  assert.equal(rpc.closed, undefined, 'allow the pending ID to arrive');
  start.reply({ thread: { id: 'thread' } });
  await assert.rejects(preparing, /Stopped before turn start/);
  await assert.rejects(c.run(), /Stopped before turn start/);
  assert.equal(store.state.threadId, 'thread');
  assert.equal(rpc.calls.some(x => x.method === 'turn/start'), false);
  assert.deepEqual(store.state.pendingWarnings, []);
  await c.close();

  // An old run can also have saved an undelivered Ctrl+C while starting.
  store.state.pendingWarnings.push({ key: 'user', severity: 'handoff' });
  const next = new FakeRpc();
  const resumed = reopen(t, c, next);
  await resumed.prepare({ resume: true });
  assert.equal(next.calls.some(x => ['thread/start', 'turn/start'].includes(x.method)), false);
  const running = resumed.run();
  await settle();
  assert.match(next.calls.find(x => x.method === 'turn/start').params.input[0].text, /First verify the actual state/);
  assert.equal(next.calls.some(x => x.method === 'turn/steer'), false);
  complete(next);
  assert.equal((await running).status, 'turn-completed');
});

test('pause or disconnect during the last quota check cannot revive a stopped controller', async t => {
  for (const reason of ['pause', 'disconnect']) {
    const { c, rpc, store } = create();
    t.after(() => c.close());
    await c.prepare({ goal: 'test' });
    const check = holdRequest(rpc, 'account/rateLimits/read');
    const running = c.run();
    await check.started;
    await assert.rejects(c.run(), /not ready/);
    if (reason === 'pause') await c.pause();
    else rpc.emit('disconnect', new Error('lost connection'));
    check.reply(quota(0));
    await assert.rejects(running, reason === 'pause' ? /Stopped before turn start/ : /lost connection/);
    assert.equal(rpc.calls.some(x => x.method === 'turn/start'), false);
    assert.equal(store.state.status, reason === 'pause' ? 'ready' : 'needs-attention');
    assert.deepEqual(store.state.pendingWarnings, []);
  }
});

test('read-only connection failure permits manual retry and does not overwrite an unloaded run', async t => {
  const { c, rpc, store } = create();
  const initial = holdRequest(rpc, 'account/read');
  const preparing = c.prepare({ goal: 'test' });
  await initial.started;
  rpc.emit('disconnect', new Error('offline'));
  initial.reject(new Error('offline'));
  await assert.rejects(preparing, /offline/);
  assert.equal(store.state.status, 'created');
  const saved = structuredClone(store.state);
  const early = new FakeRpc();
  new Controller({ cwd: process.cwd(), config: c.config, rpc: early, store });
  early.emit('disconnect', new Error('failed to spawn'));
  assert.deepEqual(store.state, saved);
  const next = new FakeRpc();
  const resumed = reopen(t, c, next);
  await resumed.prepare({ resume: true });
  assert.equal(resumed.state.threadId, 'thread');
  assert.equal(next.calls.some(x => x.method === 'turn/start'), false);
});

test('a late event for a different turn cannot steer, complete, or replace this turn’s checkpoint', async t => {
  const { c, rpc, store } = create();
  t.after(() => c.close());
  await c.prepare({ goal: 'test' });
  const event = (method, params) => rpc.emit('notification', { method, params: { threadId: 'thread', ...params } });
  event('turn/started', { turn: { id: 'old' } });
  complete(rpc, 'old');
  assert.equal(store.state.status, 'ready');
  const running = c.run(); await settle();
  event('turn/started', { turn: { id: 'other' } });
  event('item/started', { turnId: 'old', item: { type: 'commandExecution', id: 'other' } });
  complete(rpc, 'old');
  assert.equal(store.state.status, 'running');
  assert.deepEqual(store.state.tools, {});
  await c.pause();
  assert.equal(rpc.calls.find(x => x.method === 'turn/steer').params.expectedTurnId, 'turn');
  complete(rpc);
  assert.equal((await running).status, 'paused');
  const saved = structuredClone(store.state);
  complete(rpc, 'turn', 'failed');
  event('item/started', { turnId: 'turn', item: { type: 'commandExecution', id: 'late' } });
  event('account/rateLimits/updated', quota(100));
  rpc.emit('request', { id: 1, method: 'approval' });
  assert.deepEqual(store.state, saved);
});

test('a critical dip during thread setup cannot suppress the next active handoff', async t => {
  const { c, rpc } = create();
  t.after(() => c.close());
  const start = holdRequest(rpc, 'thread/start');
  rpc.used = 40;
  const preparing = c.prepare({ goal: 'test' });
  await start.started;
  c.acceptLimits(quota(91));
  start.reply({ thread: { id: 'thread' } });
  await preparing;
  rpc.used = 85;
  const running = c.run();
  await settle();
  c.acceptLimits(quota(100));
  await c.queue;
  assert.equal(c.pauseRequested, true);
  assert.equal(c.state.warnings.at(-1).warnings[0].remaining, 0);
  complete(rpc);
  assert.equal((await running).status, 'paused');
});

test('a completion from resumed history cannot finish a turn still awaiting its ID', async t => {
  const { c, rpc, store } = create();
  t.after(() => c.close());
  store.save({ ...c.state, status: 'paused', threadId: 'thread', lastTurnId: 'previous' });
  const history = holdRequest(rpc, 'thread/resume');
  const preparing = c.prepare({ resume: true });
  await history.started;
  history.reply({ thread: { id: 'thread', status: { type: 'idle' }, turns: [
    { id: 'older', status: 'completed' }, { id: 'previous', status: 'completed' }, { id: 'manual', status: 'completed' },
  ] } });
  await preparing;
  const start = holdRequest(rpc, 'turn/start');
  const running = c.run();
  await start.started;
  assert.equal(store.state.startAfterTurnId, 'manual');
  complete(rpc, 'older');
  saveCheckpoint(rpc, 'unrelated', 'unknown');
  complete(rpc, 'unknown');
  start.reply({ turn: { id: 'real' } });
  await settle();
  assert.equal(c.state.turnId, 'real');
  assert.equal(store.state.startAfterTurnId, undefined);
  assert.equal(c.state.checkpoint, null);
  complete(rpc, 'real');
  assert.equal((await running).lastTurnId, 'real');
});

test('only the start response can identify which early events to apply or which turn to steer', async t => {
  const { c, rpc, store, events } = create();
  t.after(() => c.close());
  await c.prepare({ goal: 'test' });
  const start = holdRequest(rpc, 'turn/start');
  const running = c.run();
  await start.started;
  const announce = id => rpc.emit('notification', { method: 'turn/started', params: { threadId: 'thread', turn: { id } } });
  announce('foreign');
  itemEvent(rpc, 'item/started', { type: 'commandExecution', id: 'foreign-tool' }, 'foreign');
  rpc.emit('notification', { method: 'item/started', params: { threadId: 'thread', item: { type: 'commandExecution', id: 'foreign-untagged' } } });
  saveCheckpoint(rpc, 'foreign-message', 'foreign');
  complete(rpc, 'foreign');
  await c.pause();
  assert.equal(rpc.calls.some(x => x.method === 'turn/steer'), false);
  assert.equal(store.state.status, 'starting');
  assert.equal(store.state.checkpoint.source, 'controller-initial');
  assert.equal(store.state.tools['foreign-tool'].unconfirmedTurnId, 'foreign');
  assert.equal(store.state.tools['foreign-untagged'].unconfirmedTurnId, 'foreign');
  announce('real');
  itemEvent(rpc, 'item/started', { type: 'commandExecution', id: 'ours' }, 'real');
  saveCheckpoint(rpc, 'ours', 'real');
  start.reply({ turn: { id: 'real' } });
  await settle();
  assert.deepEqual(rpc.calls.filter(x => x.method === 'turn/steer').map(x => x.params.expectedTurnId), ['real']);
  assert.equal(store.state.checkpoint.goal, 'ours');
  assert.equal(store.state.toolActivitySinceCheckpoint, false);
  assert.equal(store.state.tools.ours.status, 'outcome-unknown');
  assert.deepEqual(Object.keys(store.state.tools), ['ours']);
  assert.doesNotMatch(JSON.stringify(events), /foreign/);
  complete(rpc, 'real');
  assert.equal((await running).status, 'paused');
});

test('an early completion for the confirmed turn is replayed without steering a finished task', async t => {
  const { c, rpc, store } = create();
  t.after(() => c.close());
  await c.prepare({ goal: 'test' });
  const start = holdRequest(rpc, 'turn/start');
  const running = c.run();
  await start.started;
  c.acceptLimits(quota(90));
  saveCheckpoint(rpc, 'real');
  complete(rpc);
  assert.equal(store.state.status, 'starting');
  start.reply({ turn: { id: 'turn' } });
  assert.equal((await running).status, 'turn-completed');
  assert.equal(store.state.checkpoint.goal, 'real');
  assert.equal(rpc.calls.some(x => x.method === 'turn/steer'), false);
});

test('a disconnect before the start reply preserves unconfirmed actions but cannot commit a checkpoint', async t => {
  const { c, rpc, store } = create();
  t.after(() => c.close());
  await c.prepare({ goal: 'test' });
  const start = holdRequest(rpc, 'turn/start');
  const running = c.run();
  await start.started;
  saveCheckpoint(rpc, 'unconfirmed');
  itemEvent(rpc, 'item/started', { type: 'commandExecution', id: 'action', command: 'record receipt' });
  assert.equal(store.state.tools.action.status, 'outcome-unknown');
  assert.equal(store.state.tools.action.unconfirmedTurnId, 'turn');
  itemEvent(rpc, 'item/completed', { type: 'commandExecution', id: 'action' });
  complete(rpc);
  const error = new Error('lost connection');
  rpc.emit('disconnect', error);
  start.reject(error);
  assert.equal((await running).status, 'needs-attention');
  assert.equal(store.state.checkpoint.source, 'controller-initial');
  assert.equal(store.state.lastTurnCheckpointSaved, false);
  assert.equal(store.state.toolActivitySinceCheckpoint, true);
  assert.equal(store.state.tools.action.status, 'outcome-unknown');
  assert.equal(store.state.tools.action.command, 'record receipt');
  assert.equal(store.state.tools.action.unconfirmedTurnId, 'turn');
});

test('a pending warning receipt cannot stall a handoff, its grace period or a manual interruption', async t => {
  mockTimers(t, { apis: ['setTimeout'] });
  const { c, rpc, store } = create({ graceSeconds: 10 });
  t.after(() => c.close());
  await c.prepare({ goal: 'test' });
  const running = c.run(); await settle();
  const warning = holdRequest(rpc, 'turn/steer');
  c.acceptLimits(quota(80));
  await warning.started;
  const handoff = holdRequest(rpc, 'turn/steer');
  c.acceptLimits(quota(90));
  await settle();
  const steers = rpc.calls.filter(x => x.method === 'turn/steer');
  assert.equal(steers.length, 2);
  assert.match(steers[1].params.input[0].text, /SOFT LANDING HANDOFF/);
  t.mock.timers.tick(10000);
  await c.interrupt();
  assert.equal(rpc.calls.filter(x => x.method === 'turn/interrupt').length, 1);
  handoff.reply({ turnId: 'turn' });
  warning.reply({ turnId: 'unrelated' });
  complete(rpc, 'turn', 'interrupted');
  await running;
  assert.deepEqual(store.state.warnings.map(x => x.status), ['delivery-outcome-unknown', 'accepted']);
});

test('second Ctrl+C before the start response interrupts exactly the newly identified turn', async t => {
  const { c, rpc } = create();
  t.after(() => c.close());
  await c.prepare({ goal: 'test' });
  const start = holdRequest(rpc, 'turn/start');
  const running = c.run();
  await start.started;
  await c.pause();
  await c.interrupt();
  rpc.emit('notification', { method: 'turn/started', params: { threadId: 'thread', turn: { id: 'unrelated' } } });
  assert.equal(rpc.calls.some(x => x.method === 'turn/interrupt'), false);
  rpc.emit('notification', { method: 'turn/started', params: { threadId: 'thread', turn: { id: 'new' } } });
  start.reply({ turn: { id: 'new' } });
  await settle();
  assert.deepEqual(rpc.calls.filter(x => x.method === 'turn/interrupt').map(x => x.params.turnId), ['new']);
  assert.equal(rpc.calls.some(x => x.method === 'turn/steer'), false);
  complete(rpc, 'new', 'interrupted');
  await running;
});

test('a tool remains unconfirmed across either gap between the state and journal writes', async t => {
  const { c, rpc, store } = create();
  t.after(() => c.close());
  await c.prepare({ goal: 'test' });
  const running = c.run(); await settle();
  const onDisk = [];
  store.event = type => {
    if (type.startsWith('item/')) onDisk.push([type, store.state.tools.cmd?.status]);
  };
  const emit = (method, status) => rpc.emit('notification', { method, params: {
    threadId: 'thread', turnId: 'turn', item: { type: 'commandExecution', id: 'cmd', status },
  } });
  emit('item/started', 'inProgress');
  emit('item/completed', 'completed');
  assert.deepEqual(onDisk, [['item/started', 'outcome-unknown'], ['item/completed', 'outcome-unknown']]);
  assert.equal(store.state.tools.cmd.status, 'completed');
  complete(rpc);
  await running;
});

test('freshness expires on time even while a quota poll is still unanswered', async t => {
  mockTimers(t, { apis: ['Date', 'setInterval', 'setTimeout'], now: Date.now() });
  const { c, rpc } = create({ pollSeconds: 10, staleSeconds: 20 });
  t.after(() => c.close());
  await c.prepare({ goal: 'test' });
  const running = c.run(); await settle();
  const poll = holdRequest(rpc, 'account/rateLimits/read');
  t.mock.timers.tick(10000);
  await poll.started;
  t.mock.timers.tick(10001);
  await c.queue;
  assert.equal(c.state.limits.health, 'unknown');
  assert.match(c.state.limits.issues.join(' '), /stale/);
  assert.equal(rpc.calls.filter(x => x.method === 'turn/steer').length, 1);
  poll.reply(quota(0));
  await settle();
  assert.equal(c.state.limits.health, 'fresh');
  complete(rpc);
  assert.equal((await running).status, 'paused', 'a late reply cannot automatically resume a handoff');
});

test('a budget escalation during turn startup supersedes the queued warning for the same window', async t => {
  const { c, rpc } = create();
  t.after(() => c.close());
  rpc.used = 80;
  await c.prepare({ goal: 'test' });
  const start = holdRequest(rpc, 'turn/start');
  const running = c.run();
  await start.started;
  c.acceptLimits(quota(95));
  start.reply({ turn: { id: 'turn' } });
  await settle();
  assert.deepEqual(c.state.warnings.map(x => x.warnings.map(w => w.severity)), [['handoff']]);
  complete(rpc);
  await running;
});

test('a disconnect after a thread receipt preserves the decision to resume or create', async t => {
  for (const accepted of [true, false]) {
    const { c, rpc, store } = create();
    t.after(() => c.close());
    const start = holdRequest(rpc, 'thread/start');
    const preparing = c.prepare({ goal: 'Verify the draft' });
    await start.started;
    if (accepted) start.reply({ thread: { id: 'existing' } });
    else start.reject(Object.assign(new Error('rejected'), { code: -32000 }));
    rpc.emit('disconnect', new Error('lost connection'));
    await assert.rejects(preparing, /lost connection|rejected/);
    assert.equal(store.state.threadId, accepted ? 'existing' : null);
    assert.equal(store.state.status, accepted ? 'needs-attention' : 'created');
    assert.equal(rpc.calls.some(x => x.method === 'turn/start'), false);
    const next = new FakeRpc();
    const resumed = reopen(t, c, next);
    if (accepted) {
      const request = holdRequest(next, 'thread/resume');
      request.reply({ thread: { id: 'existing', status: { type: 'idle' }, turns: [] } });
    }
    await resumed.prepare({ resume: true });
    assert.deepEqual(next.calls.filter(x => x.method.startsWith('thread/')).map(x => x.method),
      [accepted ? 'thread/resume' : 'thread/start']);
  }
});

test('a received turn ID survives a disconnect before the controller resumes work', async t => {
  const { c, rpc, store } = create();
  t.after(() => c.close());
  await c.prepare({ goal: 'Review the draft' });
  const start = holdRequest(rpc, 'turn/start');
  const running = c.run({ resumePrompt: 'Keep my edits.' });
  await start.started;
  itemEvent(rpc, 'item/started', { id: 'foreign', type: 'commandExecution', command: 'other action' }, 'other');
  itemEvent(rpc, 'item/started', { id: 'ours', type: 'commandExecution', command: 'our action' }, 'confirmed');
  start.reply({ turn: { id: 'confirmed' } });
  rpc.emit('disconnect', new Error('lost connection'));
  await running;
  assert.equal(store.state.status, 'needs-attention');
  assert.equal(store.state.error, 'lost connection');
  assert.equal(store.state.turnId, 'confirmed');
  assert.deepEqual(Object.keys(store.state.tools), ['ours']);
  assert.equal(store.state.tools.ours.status, 'outcome-unknown');
  assert.equal(store.state.startPending, undefined);
  assert.equal(store.state.priorGuidance, 'Keep my edits.');
  assert.equal(store.state.unconfirmedResumePrompt, undefined);
  assert.equal(rpc.calls.some(x => x.method === 'turn/steer'), false);
});

test('manual retry is available only for an explicitly rejected thread creation', async t => {
  for (const uncertain of [false, true]) {
    const { c, rpc, store } = create();
    t.after(() => c.close());
    const start = holdRequest(rpc, 'thread/start');
    const preparing = c.prepare({ goal: 'test' });
    await start.started;
    start.reject(Object.assign(new Error('rejected'), { code: -32000, uncertain }));
    await assert.rejects(preparing, /rejected/);
    await c.close();
    const next = new FakeRpc();
    const resumed = reopen(t, c, next);
    if (uncertain) await assert.rejects(resumed.prepare({ resume: true }), /creation outcome is unknown/);
    else await resumed.prepare({ resume: true });
    assert.equal(next.calls.some(x => x.method === 'thread/start'), !uncertain);
    assert.equal(next.calls.some(x => x.method === 'turn/start'), false);
  }
});

test('a saved ready status cannot bypass an unconfirmed thread resume', async t => {
  const { c, store } = create();
  await c.prepare({ goal: 'test' }); await c.close();
  for (const thread of [
    { id: 'other', status: { type: 'idle' } },
    { id: 'thread', status: { type: 'notLoaded' } },
    { id: 'thread', status: { type: 'idle' }, turns: [{ status: 'inProgress' }] },
  ]) {
    const rpc = new FakeRpc();
    const resumed = new Controller({ cwd: process.cwd(), config: c.config, rpc, store });
    t.after(() => resumed.close());
    const resume = holdRequest(rpc, 'thread/resume');
    const preparing = resumed.prepare({ resume: true });
    await resume.started;
    resume.reply({ thread });
    await assert.rejects(preparing, /did not resume|unresolved turn/);
    await assert.rejects(resumed.run(), /not ready/);
    assert.equal(rpc.calls.some(x => x.method === 'turn/start'), false);
    assert.equal(store.state.threadId, 'thread');
    assert.equal(store.state.status, 'needs-attention');
    assert.match(store.state.error, /did not resume|unresolved turn/);
  }
});

test('a denial received during initialization only applies to the matching profile', async t => {
  for (const match of [true, false]) {
    const { c, rpc, store } = create();
    t.after(() => c.close());
    store.save({ ...c.state, status: 'paused', threadId: 'thread', server: { codexHome: process.cwd() } });
    rpc.initialize = async () => {
      rpc.emit('notification', { method: 'account/rateLimits/updated', params: { ordinaryUsageAllowed: false } });
      return { codexHome: match ? process.cwd() : tmpdir() };
    };
    await assert.rejects(c.prepare({ resume: true, resumePrompt: 'Keep my edits.' }), match ? /No safe start/ : /original profile/);
    assert.equal(store.state.pendingResumePrompt, match ? 'Keep my edits.' : undefined);
    assert.equal(store.state.monitor?.ordinaryUsageBlocked, match ? true : undefined);
    assert.equal(rpc.calls.some(x => x.method === 'thread/resume'), false);
  }
});

test('unsafe or malformed thread settings cannot begin a model turn', async t => {
  for (const [settings, reason] of [
    [{ cwd: '.' }, /project folder/],
    [{ cwd: null }, /project folder/],
    [{ cwd: join(process.cwd(), 'missing-project') }, /project folder/],
    [{ thread: { id: 'thread', cwd: join(process.cwd(), '..') } }, /project folder/],
    [{ approvalPolicy: 'on-request' }, /approval policy/],
    [{ approvalPolicy: { granular: { rules: true, sandbox_approval: true, mcp_elicitations: true } } }, /approval policy/],
    [{ modelProvider: 'other' }, /provider/],
    [{ thread: { id: 'thread', modelProvider: 'other' } }, /provider/],
    [{ sandbox: { type: 'workspaceWrite' } }, /sandbox/],
    [{ sandbox: { type: 'dangerFullAccess' } }, /sandbox/],
    [{ sandbox: { type: 'externalSandbox' } }, /sandbox/],
    [{ sandbox: {} }, /sandbox/],
    [{ sandbox: 'read-only' }, /sandbox/],
  ]) {
    const { c, rpc, store } = create({ sandbox: 'read-only' });
    t.after(() => c.close());
    const start = holdRequest(rpc, 'thread/start');
    const preparing = c.prepare({ goal: 'test' });
    await start.started;
    start.reply({ thread: { id: 'thread' }, ...settings });
    await assert.rejects(preparing, reason);
    await assert.rejects(c.run(), /not ready/);
    assert.equal(store.state.threadId, 'thread', 'retain the confirmed ID for manual recovery');
    assert.equal(store.state.status, 'needs-attention');
    assert.equal(rpc.calls.some(x => x.method === 'turn/start'), false);
  }
});

test('an unconfirmed approval policy blocks resume before importing tool history', async t => {
  const { c, rpc, store, events } = create();
  t.after(() => c.close());
  store.save({ ...c.state, status: 'starting', threadId: 'thread', startPending: true });
  const reply = holdRequest(rpc, 'thread/resume');
  const preparing = c.prepare({ resume: true });
  await reply.started;
  reply.reply({ approvalPolicy: 'untrusted', thread: { id: 'thread', status: { type: 'idle' }, turns: [
    { id: 'previous', status: 'completed', items: [{ type: 'commandExecution', id: 'tool' }] },
  ] } });
  await assert.rejects(preparing, /approval policy/);
  assert.deepEqual(store.state.tools, {});
  assert.equal(store.state.startPending, true);
  assert.equal(events.some(e => e.type === 'thread-resumed'), false);
  assert.equal(rpc.calls.some(x => x.method === 'turn/start'), false);
});

test('wrong project blocks start and resume until the effective directory matches the saved task', async t => {
  const other = mkdtempSync(join(tmpdir(), 'soft-landing-other-'));
  t.after(() => rmSync(other, { recursive: true, force: true }));
  const alias = join(other, 'alias');
  symlinkSync(process.cwd(), alias, process.platform === 'win32' ? 'junction' : 'dir');
  const { c, rpc, store } = create();
  const start = holdRequest(rpc, 'thread/start');
  const preparing = c.prepare({ goal: 'original goal' });
  await start.started;
  const checkpoint = store.state.checkpoint;
  start.reply({ cwd: other, thread: { id: 'thread', cwd: other } });
  await assert.rejects(preparing, /project folder/);
  assert.equal(rpc.closed, true);
  assert.equal(store.state.threadId, 'thread');
  assert.deepEqual(store.state.checkpoint, checkpoint);

  const resume = async (cwd, captured) => {
    const next = new FakeRpc();
    const resumed = reopen(t, c, next);
    const request = holdRequest(next, 'thread/resume');
    const ready = resumed.prepare({ resume: true });
    assert.equal((await request.started).threadId, 'thread');
    request.reply({ cwd, modelProvider: 'openai', sandbox: { type: 'workspaceWrite' }, approvalPolicy: 'never',
      thread: { id: 'thread', cwd: captured, status: { type: 'idle' }, turns: [] } });
    return { next, resumed, ready };
  };

  const failed = await resume(other, process.cwd());
  await assert.rejects(failed.ready, /project folder/);
  await assert.rejects(failed.resumed.run(), /not ready/);
  assert.equal(failed.next.calls.some(x => x.method === 'turn/start'), false);
  assert.equal(store.state.cwd, process.cwd());
  assert.deepEqual(store.state.checkpoint, checkpoint);

  // The thread's captured directory may predate a corrected session override.
  const fixed = await resume(alias, other);
  await fixed.ready;
  const running = fixed.resumed.run();
  await settle();
  complete(fixed.next);
  assert.equal((await running).status, 'turn-completed');
  assert.equal(fixed.next.calls.filter(x => x.method === 'turn/start').length, 1);
});

test('switching from ChatGPT to API-key billing stops the active turn', async t => {
  const { c, rpc } = create();
  t.after(() => c.close());
  await c.prepare({ goal: 'test' });
  const running = c.run(); await settle();
  const billing = authMode => rpc.emit('notification', { method: 'account/updated', params: { authMode } });
  billing('chatgpt');
  assert.equal(c.state.status, 'running');
  billing('apikey');
  assert.equal((await running).status, 'needs-attention');
  assert.match(c.state.error, /ChatGPT billing/);
  assert.equal(rpc.closed, true);
});

test('cancelling the last resume check preserves the paused task and its last known turn', async t => {
  const { c, store } = create();
  await c.prepare({ goal: 'test' });
  c.state.status = 'paused';
  c.state.lastTurnId = 'previous';
  c.persist();
  await c.close();
  const rpc = new FakeRpc();
  const resumed = new Controller({ cwd: process.cwd(), config: c.config, rpc, store });
  t.after(() => resumed.close());
  await resumed.prepare({ resume: true });
  const read = holdRequest(rpc, 'account/rateLimits/read');
  const running = resumed.run();
  await read.started;
  await resumed.pause();
  read.reject(new Error('closed'));
  await assert.rejects(running, /Stopped before turn start/);
  assert.equal(store.state.status, 'paused');
  assert.equal(store.state.lastTurnId, 'previous');
  assert.equal(store.state.checkpoint.goal, 'test');
  assert.equal(rpc.calls.some(x => x.method === 'turn/start'), false);
});

test('a failed completion journal leaves the tool unconfirmed, even if saving state succeeds', async t => {
  const { c, rpc, store } = create();
  t.after(() => c.close());
  await c.prepare({ goal: 'test' });
  const running = c.run(); await settle();
  const item = { id: 'tool', type: 'commandExecution' };
  const emit = method => rpc.emit('notification', { method, params: { threadId: 'thread', turnId: 'turn', item } });
  emit('item/started');
  saveCheckpoint(rpc, 'before completion');
  store.event = () => { throw new Error('journal unavailable'); };
  emit('item/completed');
  await running;
  assert.equal(store.state.status, 'needs-attention');
  assert.equal(store.state.tools.tool.status, 'outcome-unknown');
  assert.equal(store.state.lastTurnCheckpointSaved, true);
  assert.equal(store.state.toolActivitySinceCheckpoint, true);
});

test('a beta 1 disconnect without a turn ID survives upgrade and a quota hold', async t => {
  for (const previous of [undefined, 'old']) {
    const { cwd, store } = statusWorkspace(t);
    const rpc = new FakeRpc();
    const c = reopen(t, { cwd, store, config: validateConfig() }, rpc);
    // Beta 1 replaced the monitor on every save. After a rollback it could
    // leave a newer version's checkpoint flag on the preceding turn.
    store.save({ ...c.state, status: 'needs-attention', error: 'App-server disconnected',
      threadId: 'thread', lastTurnId: previous, lastTurnCheckpointSaved: previous ? true : undefined,
      monitor: { sent: {}, expected: {} } });
    rpc.used = 96;
    await assert.rejects(c.prepare({ resume: true }), /No safe start/);
    assert.equal(store.load().startPending, true);
    assert.equal(store.load().lastTurnCheckpointSaved, undefined);
    await c.close();
    const next = new FakeRpc();
    const resumed = reopen(t, c, next);
    const history = holdRequest(next, 'thread/resume');
    const turns = previous ? [{ id: previous, items: [{ type: 'fileChange', id: 'old-edit' }] }] : [];
    turns.push({ id: 'lost', status: 'interrupted', items: [{ id: 'receipt', type: 'commandExecution', command: 'request review' }] });
    history.reply({ thread: { id: 'thread', status: { type: 'idle' }, turns } });
    await resumed.prepare({ resume: true });
    const { tools } = store.load();
    assert.deepEqual(Object.keys(tools), ['receipt']);
    assert.equal(tools.receipt.status, 'outcome-unknown');
    assert.equal(tools.receipt.recoveredFromTurn, 'lost');
  }
});

test('a beta 1 interruption remains visible until history includes its actions', async t => {
  for (const status of ['interrupted', 'failed']) {
    const { cwd, store } = statusWorkspace(t);
    const rpc = new FakeRpc();
    const c = reopen(t, { cwd, store, config: validateConfig() }, rpc);
    store.save({ ...c.state, status, threadId: 'thread', lastTurnId: 'old', monitor: { sent: {}, expected: {} } });
    const old = { id: 'old', status, itemsView: 'notLoaded', items: [] };
    const history = holdRequest(rpc, 'thread/resume');
    history.reply({ thread: { id: 'thread', status: { type: 'idle' }, turns: [old] } });
    await c.prepare({ resume: true });
    assert.deepEqual(store.load().incompleteTurnIds, ['old']);
    const running = c.run(); await settle();
    complete(rpc);
    await running;
    await c.close();
    const next = new FakeRpc();
    const resumed = reopen(t, c, next);
    const full = { ...old, itemsView: 'full', items: [{ type: 'commandExecution', id: 'action' }] };
    holdRequest(next, 'thread/resume').reply({ thread: { id: 'thread', status: { type: 'idle' }, turns: [full, { id: 'turn', items: [] }] } });
    await resumed.prepare({ resume: true });
    assert.equal(store.load().historyIncomplete, undefined);
    assert.equal(store.load().tools.action.recoveredFromTurn, 'old');
  }
});

test('a continuation checks missing history actions without importing unrelated turns or raw output', async t => {
  const { c, rpc, store, events } = create();
  t.after(() => c.close());
  store.save({ ...c.state, status: 'starting', threadId: 'thread', lastTurnId: 'older', startPending: true,
    tools: { local: { status: 'completed', exitCode: 0 } } });
  const reply = holdRequest(rpc, 'thread/resume');
  const preparing = c.prepare({ resume: true });
  await reply.started;
  reply.reply({ thread: { id: 'thread', status: { type: 'idle' }, turns: [
    { id: 'older', status: 'completed', items: [{ type: 'commandExecution', id: 'other' }] },
    { id: 'unconfirmed', status: 'failed', items: [
      { type: 'commandExecution', id: 'local', status: 'inProgress' },
      { type: 'fileChange', id: 'patch', status: 'completed', changes: [{ diff: 'private' }] },
      { type: 'mcpToolCall', id: 'request', status: 'failed', arguments: 'private' },
      { type: 'reasoning', id: 'ignored', text: 'private' },
    ] },
  ] } });
  await preparing;
  assert.equal(store.state.toolActivitySinceCheckpoint, true);
  assert.deepEqual(Object.keys(store.state.tools), ['local', 'patch', 'request']);
  assert.equal(store.state.tools.local.status, 'completed');
  assert.equal(store.state.tools.patch.status, 'outcome-unknown');
  assert.equal(store.state.tools.patch.historyStatus, 'completed');
  assert.equal(store.state.tools.request.recoveredFromTurn, 'unconfirmed');
  const running = c.run(); await settle();
  rpc.emit('notification', { method: 'turn/completed', params: { threadId: 'thread', turn: {
    id: 'turn', status: 'completed', items: [{ type: 'reasoning', text: 'private' }],
  } } });
  await running;
  assert.equal(store.state.startPending, undefined);
  assert.doesNotMatch(JSON.stringify({ events, tools: store.state.tools }), /private/);
});

test('changing from pause to finish warns once unless the same window was already steered', async t => {
  for (const alreadyWarned of [true, false]) {
    const { c, rpc, store } = create({ mode: 'pause' });
    rpc.used = 85;
    await assert.rejects(c.prepare({ goal: 'test' }), /No safe start/);
    await c.close();
    if (alreadyWarned) {
      store.state.threadId = 'thread';
      store.state.warnings.push({
        warnings: [{ key: 'codex/primary', severity: 'warning', remaining: 18, resetsAt: defaultReset }],
        status: 'accepted', turnId: 'earlier',
      });
    }
    const next = new FakeRpc();
    next.used = 85;
    const resumed = new Controller({ cwd: process.cwd(), config: validateConfig(), rpc: next, store });
    t.after(() => resumed.close());
    await resumed.prepare({ resume: true });
    const running = resumed.run();
    await settle();
    resumed.acceptLimits(quota(85));
    await resumed.queue;
    const warnings = next.calls.filter(call => call.method === 'turn/steer');
    assert.equal(warnings.length, alreadyWarned ? 0 : 1);
    if (!alreadyWarned) assert.match(warnings[0].params.input[0].text, /^SOFT LANDING WARNING: .*"remaining":15/);
    complete(next);
    await running;
  }
});

test('a budget hold cannot hide an interrupted turn missing from the next history response', async t => {
  const { c, rpc, store } = create();
  store.save({ ...c.state, status: 'running', threadId: 'thread', turnId: 'lost', lastTurnCheckpointSaved: true });
  rpc.used = 99;
  await assert.rejects(c.prepare({ resume: true }), /No safe start/);
  assert.equal(store.state.historyIncomplete, true);
  assert.equal(store.state.lastTurnId, 'lost');
  await c.close();
  const next = new FakeRpc();
  const resumed = reopen(t, c, next);
  const notices = [];
  resumed.on('notice', text => notices.push(text));
  await resumed.prepare({ resume: true });
  assert.match(notices.join(' '), /full interrupted turn/);
  const running = resumed.run();
  await settle();
  const input = next.calls.find(x => x.method === 'turn/start').params.input[0].text;
  assert.equal(JSON.parse(input.split('\n')[1]).historyIncomplete, true);
  complete(next);
  await running;
});

test('a later turn cannot erase earlier gaps or import unrelated history', async t => {
  const { cwd, store } = statusWorkspace(t);
  const start = async (id, turns = []) => {
    const rpc = new FakeRpc();
    const c = new Controller({ cwd, config: validateConfig(), rpc, store });
    t.after(() => c.close());
    const request = rpc.request.bind(rpc);
    rpc.request = async (method, params) => {
      if (method === 'thread/resume') return { thread: { id: 'thread', status: { type: 'idle' }, turns } };
      if (method === 'turn/start') {
        rpc.prompt = params.input[0].text;
        return { turn: { id } };
      }
      return request(method, params);
    };
    await c.prepare({ goal: 'Check the review receipt.', resume: id !== 'A' });
    const running = c.run();
    await settle();
    return { rpc, running };
  };
  const a = await start('A');
  a.rpc.emit('disconnect', new Error('lost confirmation'));
  await a.running;
  const b = await start('B', [{ id: 'A', itemsView: 'notLoaded', items: [] }]);
  assert.match(b.rpc.prompt, /history for the interrupted turn is incomplete/);
  saveCheckpoint(b.rpc, 'review in progress', 'B');
  complete(b.rpc, 'B', 'interrupted');
  await b.running;
  assert.deepEqual(store.load().incompleteTurnIds, ['A', 'B']);
  const turn = id => ({ id, items: [{ type: 'commandExecution', id: 'action-' + id, command: 'record ' + id }] });
  const c = await start('C', [turn('A'), turn('unrelated'), turn('B'), turn('other')]);
  const facts = JSON.parse(c.rpc.prompt.split('\n')[1]);
  assert.equal(facts.historyIncomplete, undefined);
  assert.deepEqual(Object.keys(facts.uncertainTools), ['action-A', 'action-B']);
  assert.equal(facts.uncertainTools['action-A'].recoveredFromTurn, 'A');
  complete(c.rpc, 'C');
  await c.running;
  assert.equal(store.load().incompleteTurnIds, undefined);
});

test('turn completion recovers unseen actions without copying raw history or replacing known outcomes', async t => {
  const { c, rpc, store, events } = create();
  t.after(() => c.close());
  await c.prepare({ goal: 'Check the draft.' });
  const running = c.run(); await settle();
  const known = { id: 'local', type: 'commandExecution', command: 'check', status: 'completed' };
  itemEvent(rpc, 'item/completed', known);
  saveCheckpoint(rpc, 'draft');
  rpc.emit('notification', { method: 'turn/completed', params: { threadId: 'thread', turn: {
    id: 'turn', status: 'interrupted', items: [known,
      { type: 'mcpToolCall', id: 'review', server: 'local', tool: 'record', status: 'completed', arguments: 'omit-payload' },
      { type: 'reasoning', id: 'reason', text: 'omit-payload' }],
  } } });
  await running;
  assert.equal(store.state.tools.local.status, 'completed');
  assert.equal(store.state.tools.review.status, 'outcome-unknown');
  assert.equal(store.state.tools.review.target, 'local / record');
  assert.equal(store.state.toolActivitySinceCheckpoint, true);
  assert.deepEqual(events.find(e => e.type === 'recovered-actions').data, { turnId: 'turn', items: ['review'] });
  assert.doesNotMatch(JSON.stringify({ events, tools: store.state.tools }), /omit-payload/);
});

test('legacy starts retain their pending status through a blocked resume before history recovery', async t => {
  const { c, rpc, store } = create();
  store.save({ ...c.state, status: 'starting', threadId: 'thread', turnId: null });
  rpc.used = 99;
  await assert.rejects(c.prepare({ resume: true }), /No safe start/);
  assert.equal(store.state.startPending, true);
  await c.close();
  const next = new FakeRpc();
  const resumed = new Controller({ cwd: process.cwd(), config: validateConfig(), rpc: next, store });
  t.after(() => resumed.close());
  const history = holdRequest(next, 'thread/resume');
  const preparing = resumed.prepare({ resume: true });
  await history.started;
  history.reply({ thread: { id: 'thread', status: { type: 'idle' }, turns: [
    { id: 'previous', status: 'completed', items: [{ type: 'commandExecution', id: 'late', status: 'completed', command: 'record receipt' }] },
  ] } });
  await preparing;
  assert.equal(store.state.tools.late.status, 'outcome-unknown');
  assert.equal(store.state.tools.late.recoveredFromTurn, 'previous');
});

test('late reset metadata cannot hide a handoff while the turn ID is pending', async t => {
  const { c, rpc } = create();
  t.after(() => c.close());
  let now = Date.parse('2026-12-28T15:00:00Z');
  c.now = () => now;
  const reset = now / 1000 + 5;
  rpc.resetsAt = null;
  await c.prepare({ goal: 'test' });
  const start = holdRequest(rpc, 'turn/start');
  const running = c.run();
  await start.started;
  c.acceptLimits(quota(95, null));
  c.acceptLimits(quota(95, reset));
  now += 5100;
  c.acceptLimits(quota(95, reset));
  c.acceptLimits(quota(95, reset + 18000));
  start.reply({ turn: { id: 'turn' } });
  await settle();
  assert.equal(c.state.limits.canStart, false);
  assert.deepEqual(c.state.warnings.map(x => x.handoff), [true]);
  complete(rpc);
  assert.equal((await running).status, 'paused');
});

test('a late five-hour duration can relax a queued handoff without suppressing the next escalation', async t => {
  const { c, rpc } = create({ warningRemaining: 30, handoffRemaining: 20,
    weekdayThresholds: { timeZone: 'UTC', days: { mon: { warningRemaining: 20, handoffRemaining: 10 } } } });
  t.after(() => c.close());
  c.now = () => Date.parse('2026-12-28T15:00:00Z');
  rpc.resetsAt = c.now() / 1000 + 3600;
  await c.prepare({ goal: 'test' });
  const start = holdRequest(rpc, 'turn/start');
  const running = c.run();
  await start.started;
  const reset = rpc.resetsAt + 18000;
  c.acceptLimits({ rateLimits: { primary: { usedPercent: 85, resetsAt: reset } } });
  c.acceptLimits(quota(85, reset));
  start.reply({ turn: { id: 'turn' } });
  await settle();
  assert.deepEqual(c.state.warnings.map(x => x.handoff), [false]);
  c.acceptLimits(quota(95, reset));
  await c.queue;
  assert.equal(c.state.limits.canStart, false);
  assert.deepEqual(c.state.warnings.map(x => x.handoff), [false, true]);
  complete(rpc);
  assert.equal((await running).status, 'paused');
});

test('a withdrawn warning can fire after reset metadata disappears during preflight', async t => {
  const { c, rpc } = create();
  t.after(() => c.close());
  rpc.used = 95;
  await assert.rejects(c.prepare({ goal: 'test' }), /No safe start/);
  const next = new FakeRpc();
  next.resetsAt = null;
  next.used = 81;
  const resumed = reopen(t, c, next);
  await resumed.prepare({ resume: true });
  next.used = 79;
  const running = resumed.run();
  await settle();
  assert.deepEqual(resumed.state.warnings, []);
  resumed.acceptLimits(quota(80, null));
  await resumed.queue;
  assert.deepEqual(resumed.state.warnings.map(x => x.handoff), [false]);
  complete(next);
  await running;
});

test('a later turn prompts review without importing its instructions, actions or checkpoint', async t => {
  for (const compacted of [true, false]) {
    const { c, rpc, store, events } = create();
    t.after(() => c.close());
    const previous = 'A handoff was not confirmed.';
    store.save({ ...c.state, status: 'paused', threadId: 'thread', lastTurnId: 'managed',
      needsAttention: previous, lastTurnCheckpointSaved: true });
    const manual = { id: 'manual', status: 'completed', items: [
      { id: 'prompt', type: 'userMessage', text: 'private instruction' },
      { id: 'external', type: 'commandExecution', command: 'private command' },
      checkpointMessage('private checkpoint'),
    ] };
    const turns = compacted ? [manual] : [{ id: 'managed', items: [] }, manual];
    holdRequest(rpc, 'thread/resume').reply({ thread: { id: 'thread', status: { type: 'idle' }, turns } });
    const notices = [];
    c.on('notice', text => notices.push(text));
    await c.prepare({ resume: true, resumePrompt: 'Keep my edits.' });
    assert.match(notices.join(' '), /latest Codex turn/);
    const running = c.run(); await settle();
    const text = rpc.calls.find(call => call.method === 'turn/start').params.input[0].text;
    const facts = JSON.parse(text.split('\n')[1]);
    assert.ok(facts.needsAttention.includes(previous));
    assert.match(facts.needsAttention, /latest Codex turn/);
    assert.deepEqual(facts.uncertainTools, {});
    assert.match(text, /newer instructions/);
    assert.match(text, /User continuation: Keep my edits/);
    assert.doesNotMatch(JSON.stringify({ events, text, state: store.state }), /private (instruction|command|checkpoint)/);
    complete(rpc);
    await running;
  }
});

test('a later Codex turn invalidates a shared save even when quota stops dispatch', async t => {
  const { cwd, store, status } = statusWorkspace(t);
  const rpc = new FakeRpc();
  const c = reopen(t, { cwd, store, config: validateConfig() }, rpc);
  const prior = 'Private handoff issue.';
  const state = { ...c.state, status: 'paused', threadId: 'thread', lastTurnId: 'managed',
    lastTurnCheckpointSaved: true, needsAttention: prior };
  store.checkpoint({ source: 'agent', goal: 'Request a review once.', files: [], nextStep: 'Submit the request.' },
    state, { includeGit: false });
  const { args } = sharePreview(cwd, store.id);
  const client = checkpointTools(cwd, args[1]);
  const turns = [{ id: 'managed', items: [] }, { id: 'manual', status: 'completed', items: [
    { type: 'commandExecution', id: 'request', command: 'private command', status: 'completed', exitCode: 0 },
    { type: 'agentMessage', id: 'reply', text: 'private receipt' },
  ] }];
  holdRequest(rpc, 'thread/resume').reply({ thread: { id: 'thread', status: { type: 'idle' }, turns } });
  await c.prepare({ resume: true });
  rpc.used = 92;
  await assert.rejects(c.run(), /Quota became/);
  await c.close();
  const held = status('--run', store.id);
  assert.equal(held.status, 'waiting-for-budget');
  assert.equal(held.needsAttention, prior);
  assert.match(held.checkpointWarning ?? '', /latest Codex turn/);
  assert.throws(() => client.call('review_checkpoint', { id: store.id }), /preview.*reconnect/i);
  assert.throws(() => checkpointTools(cwd, args[1]), /shared save changed/);
  const { review } = sharePreview(cwd, store.id);
  assert.match(review.managed.warning, /latest Codex turn/);
  assert.doesNotMatch(JSON.stringify(review), /private/i);
  assert.doesNotMatch(JSON.stringify(store.load()), /private command|private receipt/);

  // An empty history cannot rule out the newer work. Keep both warnings
  // until the new turn has a receipt.
  const next = new FakeRpc(), resumed = reopen(t, c, next);
  await resumed.prepare({ resume: true });
  const start = holdRequest(next, 'turn/start');
  const running = resumed.run();
  const input = (await start.started).input[0].text;
  const facts = JSON.parse(input.split('\n')[1]);
  assert.ok(facts.needsAttention.includes(prior));
  assert.match(facts.needsAttention, /latest Codex turn/);
  assert.doesNotMatch(input, /private command|private receipt/);
  assert.match(sharePreview(cwd, store.id).review.managed.warning, /latest Codex turn/);
  start.reply({ turn: { id: next.turnId } });
  await settle();
  saveCheckpoint(next, 'Verified the receipt.');
  complete(next);
  await running;
  assert.equal(sharePreview(cwd, store.id).review.managed.warning, undefined);
});

async function retryWithHiddenManualTurn(t) {
  const { c, rpc, store, events } = create();
  store.save({ ...c.state, status: 'paused', threadId: 'thread', lastTurnId: 'managed', lastTurnCheckpointSaved: true });
  const action = { type: 'commandExecution', id: 'outside', command: 'private command' };
  const turns = [{ id: 'managed', items: [] }, { id: 'manual', status: 'completed', items: [action, checkpointMessage('private checkpoint')] }];
  const history = { thread: { id: 'thread', status: { type: 'idle' }, turns } };
  holdRequest(rpc, 'thread/resume').reply(history);
  await c.prepare({ resume: true, resumePrompt: 'Keep my title.' });
  rpc.used = 98;
  await assert.rejects(c.run(), /Quota became/);
  await c.close();

  const next = new FakeRpc(), resumed = reopen(t, c, next);
  await resumed.prepare({ resume: true }); // This snapshot has no turns.
  const start = holdRequest(next, 'turn/start');
  const running = resumed.run();
  const input = (await start.started).input[0].text;
  assert.match(input, /User continuation: Keep my title/);
  assert.doesNotMatch(input, /private command|private checkpoint/);
  return { resumed, next, start, running, store, events, history, action };
}

test('a manual turn hidden on retry cannot fill a lost start receipt', async t => {
  const { resumed, start, running, store, events, history } = await retryWithHiddenManualTurn(t);
  start.reject(Object.assign(new Error('Lost start reply'), { uncertain: true }));
  await running;
  const rpc = new FakeRpc(), retry = reopen(t, resumed, rpc);
  holdRequest(rpc, 'thread/resume').reply(history);
  await retry.prepare({ resume: true });
  assert.deepEqual(store.state.tools, {});
  assert.equal(store.state.historyIncomplete, true);
  assert.equal(store.state.unconfirmedResumePrompt, 'Keep my title.');
  assert.doesNotMatch(JSON.stringify({ events, state: store.state }), /private command|private checkpoint/);
});

test('a manual turn hidden on retry cannot acknowledge new guidance on replay', async t => {
  const { next, start, running, store, events, action } = await retryWithHiddenManualTurn(t);
  itemEvent(next, 'item/completed', action, 'manual');
  complete(next, 'manual');
  start.reply({ turn: { id: 'manual' } });
  assert.equal((await running).status, 'needs-attention');
  assert.equal(store.state.lastTurnId, 'managed');
  assert.equal(store.state.unconfirmedResumePrompt, 'Keep my title.');
  assert.equal(store.state.priorGuidance, undefined);
  assert.deepEqual(store.state.tools, {});
  assert.doesNotMatch(JSON.stringify({ events, state: store.state }), /private command|private checkpoint/);
});

test('same-thread activity during the last quota check stops dispatch and preserves pending guidance', async t => {
  for (const [method, params] of [
    ['thread/status/changed', { status: { type: 'active' } }],
    ['turn/started', { turn: { id: 'manual' } }],
    ['turn/completed', { turn: { id: 'manual', status: 'completed' } }],
    ['item/started', { turnId: 'manual', item: { type: 'commandExecution', id: 'outside', command: 'private' } }],
  ]) {
    const { c, rpc, store } = create();
    t.after(() => c.close());
    store.save({ ...c.state, status: 'paused', threadId: 'thread', lastTurnId: 'managed',
      lastTurnCheckpointSaved: true, unconfirmedResumePrompt: 'Keep the footer.' });
    const turns = [{ id: 'managed', items: [] }];
    holdRequest(rpc, 'thread/resume').reply({ thread: { id: 'thread', status: { type: 'idle' }, turns } });
    await c.prepare({ resume: true, resumePrompt: 'Keep my edits.' });
    const read = holdRequest(rpc, 'account/rateLimits/read');
    const running = c.run().catch(error => error);
    await read.started;
    rpc.emit('notification', { method, params: { threadId: 'thread', ...params } });
    read.reply(quota(0));
    await settle();
    assert.equal(rpc.calls.some(call => call.method === 'turn/start'), false);
    assert.match((await running).message, /thread changed.*review/i);
    assert.equal(store.state.status, 'needs-attention');
    assert.equal(store.state.pendingResumePrompt, 'Keep my edits.');
    assert.equal(store.state.unconfirmedResumePrompt, 'Keep the footer.');
    assert.equal(store.state.lastTurnId, 'managed');
    assert.equal(store.state.lastTurnCheckpointSaved, true);
    assert.deepEqual(store.state.tools, {});
  }
});

test('a replay of a known turn or activity in another thread leaves resume available', async t => {
  const { c, rpc, store } = create();
  t.after(() => c.close());
  store.save({ ...c.state, status: 'paused', threadId: 'thread', lastTurnId: 'managed' });
  const turns = [{ id: 'older', items: [] }, { id: 'managed', items: [] }];
  holdRequest(rpc, 'thread/resume').reply({ thread: { id: 'thread', status: { type: 'idle' }, turns } });
  await c.prepare({ resume: true });
  complete(rpc, 'older');
  rpc.emit('notification', { method: 'turn/started', params: { threadId: 'other', turn: { id: 'manual' } } });
  const running = c.run(); await settle();
  complete(rpc);
  assert.equal((await running).status, 'turn-completed');
});

test('a new turn in the same batch as the idle snapshot stops resume before history recovery', async t => {
  const { c, rpc, store } = create();
  t.after(() => c.close());
  store.save({ ...c.state, status: 'paused', threadId: 'thread', lastTurnId: 'managed' });
  const reply = holdRequest(rpc, 'thread/resume');
  const preparing = c.prepare({ resume: true, resumePrompt: 'Keep my edits.' });
  await reply.started;
  const turns = [{ id: 'managed', items: [{ id: 'step', type: 'commandExecution', command: 'record' }] }];
  reply.reply({ thread: { id: 'thread', status: { type: 'idle' }, turns } });
  rpc.emit('notification', { method: 'turn/started', params: { threadId: 'thread', turn: { id: 'manual' } } });
  await assert.rejects(preparing, /thread changed.*review/i);
  assert.equal(store.state.pendingResumePrompt, 'Keep my edits.');
  assert.deepEqual(store.state.tools, {});
  assert.equal(rpc.calls.some(call => call.method === 'turn/start'), false);
});

test('a compacted turn known from a gap or tool cannot serve as a new start receipt', async t => {
  const tool = { type: 'commandExecution', status: 'outcome-unknown' };
  for (const saved of [
    { historyIncomplete: true, incompleteTurnIds: ['earlier'] },
    { tools: { upload: { ...tool, unconfirmedTurnId: 'earlier' } } },
    { tools: { upload: { ...tool, recoveredFromTurn: 'earlier' } } },
  ]) {
    const { c, rpc, store } = create();
    t.after(() => c.close());
    store.save({ ...c.state, status: 'paused', threadId: 'thread', lastTurnId: 'managed',
      ...saved });
    const turns = [{ id: 'managed', items: [] }];
    holdRequest(rpc, 'thread/resume').reply({ thread: { id: 'thread', status: { type: 'idle' }, turns } });
    await c.prepare({ resume: true, resumePrompt: 'Keep my title.' });
    const start = holdRequest(rpc, 'turn/start');
    const running = c.run();
    await start.started;
    complete(rpc, 'earlier');
    start.reply({ turn: { id: 'earlier' } });
    assert.match((await running).error, /unexpected turn ID/);
    assert.equal(store.state.unconfirmedResumePrompt, 'Keep my title.');
    assert.equal(store.state.priorGuidance, undefined);
    assert.equal(store.state.lastTurnId, 'managed');
    assert.deepEqual(store.state.incompleteTurnIds, saved.incompleteTurnIds);
  }
});

test('only a known completed replay can account for an active status before the idle snapshot', async t => {
  for (const id of ['managed', 'unknown', null]) {
    const { c, rpc, store } = create();
    t.after(() => c.close());
    store.save({ ...c.state, status: 'paused', threadId: 'thread', lastTurnId: 'managed' });
    const resume = holdRequest(rpc, 'thread/resume');
    const preparing = c.prepare({ resume: true, resumePrompt: 'Keep my title.' });
    await resume.started;
    const status = type => rpc.emit('notification', { method: 'thread/status/changed', params: { threadId: 'thread', status: { type } } });
    status('active');
    if (id) complete(rpc, id);
    status('idle');
    const turns = [{ id: 'managed', status: 'completed', items: [] }];
    resume.reply({ thread: { id: 'thread', status: { type: 'idle' }, turns } });
    if (id === 'managed') await preparing;
    else await assert.rejects(preparing, /thread changed.*review/i);
    assert.equal(store.state.pendingResumePrompt, 'Keep my title.');
  }
});

test('a snapshot missing a known later turn keeps the older handoff warning and the later activity', async t => {
  const { c, rpc, store } = create();
  const prior = 'A handoff was not confirmed.';
  store.save({ ...c.state, status: 'paused', threadId: 'thread', lastTurnId: 'managed', needsAttention: prior });
  const old = { id: 'managed', items: [] };
  const history = turns => ({ thread: { id: 'thread', status: { type: 'idle' }, turns } });
  holdRequest(rpc, 'thread/resume').reply(history([old, { id: 'manual', items: [] }]));
  await c.prepare({ resume: true, resumePrompt: 'Keep my title.' });
  rpc.used = 98;
  await assert.rejects(c.run(), /Quota became/);
  await c.close();
  const next = new FakeRpc(), resumed = reopen(t, c, next);
  holdRequest(next, 'thread/resume').reply(history([old]));
  await resumed.prepare({ resume: true });
  const running = resumed.run(); await settle();
  const text = next.calls.find(call => call.method === 'turn/start').params.input[0].text;
  // A shorter snapshot cannot prove that the manual action did not run.
  const warning = JSON.parse(text.split('\n')[1]).needsAttention;
  assert.ok(warning.includes(prior));
  assert.match(warning, /latest Codex turn/);
  assert.match(text, /User continuation: Keep my title/);
  complete(next); await running;
});

async function checkHeldSave(t, original, warning) {
  const { cwd, store } = original;
  const rpc = new FakeRpc();
  rpc.used = 95;
  const retry = reopen(t, original, rpc);
  await assert.rejects(retry.prepare({ resume: true }), /No safe start/);
  assert.equal(rpc.calls.some(call => call.method === 'thread/resume'), false);
  const held = store.load();
  assert.equal(held.status, 'waiting-for-budget');
  const { args, review } = sharePreview(cwd, store.id);
  assert.match(review.managed.warning, warning);
  const result = checkpointTools(cwd, args[1]).call('review_checkpoint', { id: store.id });
  assert.equal(result, JSON.stringify(review));
  const preview = taskPreview(held);
  assert.match(preview, warning);
  assert.match(preview, /Saved step +Submit the request\./);
  assert.doesNotMatch(preview, /Next +Submit the request\./);
}

for (const cause of ['a turn during the final quota check', 'an active thread', 'a journal failure', 'a disconnect', 'a cancellation']) {
  test('a quota hold keeps a clean share invalid after ' + cause, async t => {
    const { cwd, store } = statusWorkspace(t);
    const rpc = new FakeRpc();
    const c = reopen(t, { cwd, store, config: validateConfig() }, rpc);
    const state = { ...c.state, status: 'turn-completed', threadId: 'thread',
      lastTurnId: 'managed', lastTurnCheckpointSaved: true };
    store.checkpoint({ source: 'agent', goal: 'Request a review once.', files: [], nextStep: 'Submit the request.' },
      state, { includeGit: false });
    const { args, review } = sharePreview(cwd, store.id);
    assert.equal(review.managed.warning, undefined);
    const client = checkpointTools(cwd, args[1]);

    const turns = [{ id: 'managed', status: 'completed', items: [] }];
    const active = cause === 'an active thread';
    if (active || cause === 'a journal failure') {
      turns.push({ id: 'manual', status: active ? 'inProgress' : 'completed', items: [] });
    }
    const status = { type: active ? 'active' : 'idle' };
    holdRequest(rpc, 'thread/resume').reply({ thread: { id: 'thread', status, turns } });
    if (active) await assert.rejects(c.prepare({ resume: true }), /still active/);
    else if (cause === 'a journal failure') {
      const event = store.event.bind(store);
      store.event = (type, data) => {
        if (type === 'thread-resumed') throw new Error('Journal unavailable');
        event(type, data);
      };
      await assert.rejects(c.prepare({ resume: true }), /Journal unavailable/);
      store.event = event;
    } else {
      await c.prepare({ resume: true });
      const read = holdRequest(rpc, 'account/rateLimits/read');
      const expected = cause === 'a disconnect' ? /offline/ : cause === 'a cancellation' ? /Stopped before/ : /thread changed.*review/i;
      const stopped = assert.rejects(c.run(), expected);
      await read.started;
      complete(rpc, 'manual');
      if (cause === 'a disconnect') rpc.emit('disconnect', new Error('offline'));
      if (cause === 'a cancellation') await c.pause();
      read.reply(quota(0));
      await stopped;
    }
    await c.close();
    assert.equal(rpc.calls.some(call => call.method === 'turn/start'), false);
    assert.throws(() => checkpointTools(cwd, args[1]), /shared save changed/);
    await checkHeldSave(t, c, /latest Codex turn/);
    assert.throws(() => client.call('review_checkpoint', { id: store.id }), /preview.*reconnect/i);
    assert.throws(() => checkpointTools(cwd, args[1]), /shared save changed/);
  });
}

for (const status of ['failed', 'interrupted']) {
  test('a quota hold keeps the warning for the previous ' + status + ' turn with a valid save', async t => {
    const { cwd, store } = statusWorkspace(t);
    const rpc = new FakeRpc();
    const c = reopen(t, { cwd, store, config: validateConfig() }, rpc);
    await c.prepare({ goal: 'Request a review once.' });
    const running = c.run(); await settle();
    const note = checkpointMessage('Request a review once.', 'Submit the request.');
    itemEvent(rpc, 'item/completed', note);
    // Full history rules out a separate warning about missing actions.
    const turn = { id: rpc.turnId, status, itemsView: 'full', items: [note] };
    rpc.emit('notification', { method: 'turn/completed', params: { threadId: 'thread', turn } });
    assert.equal((await running).status, status);
    await c.close();
    const warning = new RegExp(status);
    assert.match(sharePreview(cwd, store.id).review.managed.warning, warning);
    await checkHeldSave(t, c, warning);
  });
}

test('a fresh save clears the warning but an older manual turn still cannot acknowledge new instructions', async t => {
  const { resumed, next, start, running, store, action } = await retryWithHiddenManualTurn(t);
  start.reply({ turn: { id: next.turnId } });
  await settle();
  saveCheckpoint(next, 'Verified prior work.');
  complete(next);
  await running;
  await resumed.close();

  const rpc = new FakeRpc(), retry = reopen(t, resumed, rpc);
  await retry.prepare({ resume: true, resumePrompt: 'Use plain text.' }); // History is empty again.
  const dispatch = holdRequest(rpc, 'turn/start');
  const done = retry.run();
  assert.doesNotMatch((await dispatch.started).input[0].text, /latest Codex turn/);
  itemEvent(rpc, 'item/completed', action, 'manual');
  complete(rpc, 'manual');
  dispatch.reply({ turn: { id: 'manual' } });
  assert.equal((await done).status, 'needs-attention');
  assert.equal(store.state.lastTurnId, next.turnId);
  assert.equal(store.state.unconfirmedResumePrompt, 'Use plain text.');
  assert.deepEqual(store.state.tools, {});
});

test('a known manual turn cannot fill a lost receipt when snapshots reveal earlier work out of order', async t => {
  const { c, rpc, store } = create();
  store.save({ ...c.state, status: 'paused', threadId: 'thread', lastTurnId: 'managed', lastTurnCheckpointSaved: true });
  const managed = { id: 'managed', items: [] }, earlier = { id: 'earlier', items: [] };
  const later = { id: 'later', items: [{ type: 'commandExecution', id: 'outside', command: 'private command' }] };
  const history = turns => ({ thread: { id: 'thread', status: { type: 'idle' }, turns } });
  holdRequest(rpc, 'thread/resume').reply(history([managed, later]));
  await c.prepare({ resume: true });
  rpc.used = 98;
  await assert.rejects(c.run(), /Quota became/);
  await c.close();

  const next = new FakeRpc(), resumed = reopen(t, c, next);
  holdRequest(next, 'thread/resume').reply(history([managed, earlier]));
  await resumed.prepare({ resume: true, resumePrompt: 'Keep my title.' });
  const start = holdRequest(next, 'turn/start');
  const running = resumed.run();
  await start.started;
  start.reject(Object.assign(new Error('Lost start reply'), { uncertain: true }));
  await running;
  await resumed.close();

  const last = new FakeRpc(), retry = reopen(t, resumed, last);
  holdRequest(last, 'thread/resume').reply(history([managed, earlier, later]));
  await retry.prepare({ resume: true });
  assert.deepEqual(store.state.tools, {});
  assert.equal(store.state.historyIncomplete, true);
  assert.equal(store.state.unconfirmedResumePrompt, 'Keep my title.');
});
