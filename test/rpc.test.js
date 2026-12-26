import test from 'node:test';
import { mockTimers } from './mock-timers.js';
import assert from 'node:assert/strict';
import { AppServer } from '../src/rpc.js';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
const fixture = fileURLToPath(new URL('./fixtures/rpc-server.js', import.meta.url));
const make = (timeoutMs = 2000) => new AppServer({ executable: process.execPath, args: [fixture], timeoutMs });

test('RPC handshake, concurrent IDs, notifications, malformed lines and child lifecycle', async () => {
  const rpc = make();
  try {
    assert.deepEqual(await rpc.initialize(), { test: true });
    const notices = [], diagnostics = []; rpc.on('notification', x => notices.push(x)); rpc.on('diagnostic', x => diagnostics.push(x));
    const [slow, fast] = await Promise.all([rpc.request('echo', { value: 1, delay: 30 }), rpc.request('echo', { value: 2 })]);
    assert.equal(slow.value, 1); assert.equal(fast.value, 2);
    await rpc.request('notify'); assert.equal(notices[0].method, 'sample'); assert.equal(diagnostics.length, 2);
  } finally { await rpc.close(); }
  assert.ok(rpc.child.exitCode !== null || rpc.child.signalCode !== null);
});
test('RPC timeout has uncertain outcome and does not resend; disconnect rejects pending work', async () => {
  const rpc = make();
  try {
    await rpc.initialize();
    const normalTimeout = rpc.timeoutMs;
    rpc.timeoutMs = 200; // Only the deliberately unanswered request needs a short timeout.
    await assert.rejects(rpc.request('no-reply'), error => error.uncertain === true);
    rpc.timeoutMs = normalTimeout;
    assert.equal(rpc.pending.size, 0);
    await assert.rejects(rpc.request('reject'), e => e.code === -32000 && !e.uncertain);
    await assert.rejects(rpc.request('exit'), e => /disconnected/.test(e.message) && e.uncertain === true);
    await assert.rejects(rpc.request('already-closed'), e => /disconnected/.test(e.message) && !e.uncertain);
  } finally { await rpc.close(); }
});
test('model API keys are not inherited by the spawned server', async () => {
  const old = process.env.OPENAI_API_KEY;
  process.env.OPENAI_API_KEY = 'test-only-value';
  const rpc = make();
  try { await rpc.initialize(); assert.deepEqual(await rpc.request('env'), { openai: false, codex: false }); }
  finally { await rpc.close(); if (old === undefined) delete process.env.OPENAI_API_KEY; else process.env.OPENAI_API_KEY = old; }
});
test('missing executable reports startup error without hanging', async () => {
  const rpc = new AppServer({ executable: 'soft-landing-does-not-exist-72391', timeoutMs: 500 });
  await assert.rejects(rpc.initialize(), e => e.code === 'ENOENT' && !e.uncertain);
  await rpc.close();
});

test('stdout loss disconnects pending work even when the child stays alive', async t => {
  const rpc = make();
  t.after(() => rpc.close());
  await rpc.initialize();
  // Close the reader directly. The Windows runtime can retain a duplicate
  // output handle in a live child even after its descriptor 1 is closed.
  const pending = rpc.request('no-reply');
  rpc.child.stdout.destroy();
  await assert.rejects(pending, e => e.uncertain && /stdout closed/.test(e.message));
  assert.equal(rpc.pending.size, 0);
  assert.equal(rpc.child.exitCode, null);
  await rpc.close();
  assert.ok(rpc.child.exitCode !== null || rpc.child.signalCode !== null);
});

test('shutdown releases server pipes even when a background helper inherited them', async t => {
  const rpc = make();
  t.after(() => rpc.close());
  await rpc.initialize();
  await assert.rejects(rpc.request('exit-with-helper'), /disconnected/);
  await rpc.close();
  assert.equal(rpc.child.stdout.destroyed, true);
  assert.equal(rpc.child.stderr.destroyed, true);
});

test('shutdown waits for a noncooperative child to exit after escalation', { skip: process.platform === 'win32' }, async t => {
  const rpc = make();
  t.after(() => rpc.close());
  await rpc.initialize();
  await rpc.request('ignore-term');
  mockTimers(t, { apis: ['setTimeout'] });
  const closing = rpc.close();
  assert.equal(rpc.close(), closing);
  t.mock.timers.tick(2000);
  await closing;
  assert.equal(rpc.child.signalCode, 'SIGKILL');
});

test('a POSIX terminal interrupt leaves the app-server available for orderly pause', { skip: process.platform === 'win32' }, () => {
  // The client is the leader of a disposable process group. Only this
  // group receives SIGINT, exactly as if Ctrl+C was pressed in its terminal.
  const client = `
    import { AppServer } from ${JSON.stringify(new URL('../src/rpc.js', import.meta.url).href)};
    import { once } from 'node:events';
    const rpc = new AppServer({ executable: process.execPath, args: [${JSON.stringify(fixture)}] });
    try {
      await rpc.initialize();
      const interrupt = once(process, 'SIGINT');
      process.kill(-process.pid, 'SIGINT');
      await interrupt;
      const response = await rpc.request('echo', { value: 'ready' });
      console.log(response.value);
    } finally { await rpc.close(); }
  `;
  const result = spawnSync(process.execPath, ['--input-type=module', '--eval', client], {
    detached: true, encoding: 'utf8', timeout: 5000,
  });
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout.trim(), 'ready');
});
