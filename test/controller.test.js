import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Controller } from '../src/controller.js';
import { validateConfig } from '../src/config.js';
import { RunStore } from '../src/store.js';

// Each later reset timestamp signals a new quota period to the monitor.
const defaultReset = Math.floor(Date.now() / 1000) + 10000;
const quota = (used, resetsAt = defaultReset) => ({ rateLimits: { limitId: 'codex', primary: { usedPercent: used, windowDurationMins: 300, resetsAt } } });
class FakeRpc extends EventEmitter {
  calls = []; auth = 'chatgpt'; used = 0;
  async initialize() { return { userAgent: 'fake' }; }
  async request(method, params) {
    this.calls.push({ method, params });
    if (method === 'account/read') return { account: { type: this.auth } };
    if (method === 'account/rateLimits/read') { if (this.outage) throw new Error('offline'); return quota(this.used, this.resetsAt); }
    if (method === 'thread/start') return { thread: { id: 'thread' }, model: 'fake' };
    if (method === 'thread/resume') return { thread: { id: 'thread', status: { type: this.resumeStatus || 'idle' }, turns: [] } };
    if (method === 'turn/steer') { if (this.steerError) throw this.steerError; return { turnId: params.expectedTurnId }; }
    if (method === 'turn/start') { this.emit('notification', { method: 'turn/started', params: { threadId: 'thread', turn: { id: 'turn' } } }); return { turn: { id: 'turn' } }; }
    return {};
  }
  reject() {} close() { this.closed = true; }
}
function create(config = {}) {
  const rpc = new FakeRpc(), events = [];
  const store = { id: 'run', save(s) { this.state = structuredClone(s); }, event(type, data) { events.push({ type, data }); }, checkpoint(cp, state) { state.checkpoint = cp; this.save(state); }, load() { return this.state; } };
  const c = new Controller({ cwd: process.cwd(), config: validateConfig(config), rpc, store });
  return { c, rpc, store, events };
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
test('poll outage becomes stale pause, and monitoring never creates model turns', async () => {
  const { c, rpc } = create(); await c.prepare({ goal: 'test' }); c.state.turnId = 'turn';
  c.now = () => Date.now() + 181000; rpc.outage = true; await c.poll(); await c.queue;
  assert.equal(c.pauseRequested, true); assert.equal(rpc.calls.some(x => x.method === 'turn/start'), false); await c.close();
});
test('disconnect preserves incomplete tool outcome and stops unmanaged execution', async () => {
  const { c, rpc, store } = create(); await c.prepare({ goal: 'test' });
  c.onNotification({ method: 'item/started', params: { threadId: 'thread', item: { type: 'commandExecution', id: 'cmd', command: 'example' } } });
  rpc.emit('disconnect', new Error('lost connection'));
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
  store.checkpoint = () => { throw new Error('disk full'); };
  rpc.emit('notification', { method: 'item/completed', params: { threadId: 'thread', item: { type: 'agentMessage', id: 'msg', text: '<soft-landing-checkpoint>{"goal":"test","completed":[],"files":[],"tests":[],"open":[],"uncertain":[],"nextStep":"verify"}</soft-landing-checkpoint>' } } });
  assert.equal(c.state.status, 'needs-attention'); assert.equal(rpc.closed, true);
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

function statusAfterTurns(t) {
  const { cwd, store, status } = statusWorkspace(t);
  const completeTurn = async (resume, text) => {
    const rpc = new FakeRpc();
    const c = new Controller({ cwd, config: validateConfig(), rpc, store });
    try {
      await c.prepare({ goal: 'test', resume });
      const running = c.run();
      await new Promise(resolve => setImmediate(resolve));
      rpc.emit('notification', { method: 'item/completed', params: { threadId: 'thread', turnId: 'turn', item: { type: 'agentMessage', id: 'msg', text } } });
      rpc.emit('notification', { method: 'turn/completed', params: { threadId: 'thread', turn: { id: 'turn', status: 'completed' } } });
      await running;
    } finally { await c.close(); }
    return status('--run', store.id);
  };
  return { store, status, completeTurn };
}

test('status reports a missing first agent checkpoint after turn completion', async t => {
  const { completeTurn } = statusAfterTurns(t);
  const initial = await completeTurn(false, 'Ordinary final response.');
  assert.equal(initial.status, 'turn-completed');
  assert.match(initial.checkpointWarning, /No valid agent checkpoint has been saved yet/);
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
  assert.match(missing.checkpointWarning, /No new valid checkpoint was saved/);
  assert.equal(missing.checkpoint, saved.checkpoint);
  assert.equal(missing.nextStep, saved.nextStep);
  assert.ok(existsSync(join(store.dir, saved.checkpoint)));
  assert.deepEqual(status(), missing);

  const updated = await completeTurn(true, checkpoint('updated next step'));
  assert.equal(updated.checkpointWarning, undefined);
  assert.notEqual(updated.checkpoint, saved.checkpoint);
  assert.equal(updated.nextStep, 'updated next step');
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
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { c, rpc } = create({ graceSeconds: 10 }); await c.prepare({ goal: 'test' }); c.state.turnId = 'turn';
  c.acceptLimits(quota(95)); await c.queue;
  t.mock.timers.tick(10000); await Promise.resolve();
  assert.ok(rpc.calls.some(x => x.method === 'turn/interrupt'));
  assert.equal(rpc.calls.some(x => x.method === 'turn/start'), false); await c.close();
});
test('resume inspects state, carries uncertain tools and waits for explicit run', async () => {
  const { c, store } = create(); await c.prepare({ goal: 'original objective' });
  c.state.tools.cmd = { status: 'outcome-unknown', command: 'side effect' }; c.state.status = 'paused'; c.persist(); await c.close();
  const rpc = new FakeRpc(), resumed = new Controller({ cwd: process.cwd(), config: validateConfig(), rpc, store });
  await resumed.prepare({ resume: true });
  assert.ok(resumed.state.resumeInspection.at); assert.equal(rpc.calls.some(x => x.method === 'turn/start'), false);
  const run = resumed.run({ resumePrompt: '' }); await new Promise(resolve => setImmediate(resolve));
  const input = rpc.calls.find(x => x.method === 'turn/start').params.input[0].text;
  assert.match(input, /original objective/); assert.match(input, /outcome-unknown/); assert.match(input, /First verify the actual state/);
  rpc.emit('notification', { method: 'turn/completed', params: { threadId: 'thread', turn: { id: 'turn', status: 'completed' } } }); await run; await resumed.close();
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
  assert.equal(steerCalls().length, 0, 'same-window warnings remain suppressed at 15%');

  await reportQuota(90);
  assert.equal(steerCalls().length, 1, 'first critical reading after resume requests one handoff');
  assert.equal(steerCalls()[0].params.expectedTurnId, resumed.state.turnId);
  assert.match(steerCalls()[0].params.input[0].text, /^SOFT LANDING HANDOFF:/);
  await reportQuota(90);
  assert.equal(steerCalls().length, 1, 'repeated critical reading does not request another handoff');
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

    c.now = () => monday + 1000;
    c.onNotification({ method: 'turn/started', params: { threadId: 'thread', turn: { id: 'turn' } } });
    await c.queue;
    const steers = rpc.calls.filter(call => call.method === 'turn/steer');
    assert.equal(rpc.calls.filter(call => call.method === 'account/rateLimits/read').length, 1);
    assert.deepEqual(c.state.pendingWarnings, []);
    if (expected) {
      assert.equal(steers.length, 1);
      assert.deepEqual(c.state.warnings[0].warnings.map(w => w.severity), [expected]);
      assert.equal(c.pauseRequested, true);
    } else {
      assert.equal(steers.length, 0);
      assert.equal(c.monitor.saved().sent['codex/primary'], undefined, 'an undelivered warning does not suppress later warnings');
    }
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

test('only loaded threads use provider-specific reads, including after resume and on poll failure', async t => {
  const { c, rpc, store } = create();
  rpc.initialize = async () => ({ userAgent: 'codex_soft_landing/0.180.0 (fixture)' });
  await c.prepare({ goal: 'test' });
  await c.poll();
  await c.close();
  const next = new FakeRpc();
  next.initialize = rpc.initialize;
  const resumed = new Controller({ cwd: process.cwd(), config: c.config, rpc: next, store });
  t.after(() => resumed.close());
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
