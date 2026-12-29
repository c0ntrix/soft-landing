import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { existsSync, mkdtempSync, mkdirSync, symlinkSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { findCodex } from '#app/environment.js';
import { doctor } from '#app/doctor.js';
import { listRuns } from '#app/runs.js';
import { RunStore } from '#app/store.js';

test('discovery finds a desktop executable without Node or Codex on PATH', () => {
  const root = mkdtempSync(join(tmpdir(), 'landing-discovery-'));
  try {
    const binary = join(root, 'OpenAI', 'Codex', 'bin', 'version', 'codex.exe');
    mkdirSync(join(binary, '..'), { recursive: true }); writeFileSync(binary, 'fixture');
    assert.equal(findCodex({ LOCALAPPDATA: root, PATH: '' }, 'win32'), binary);
    assert.throws(() => findCodex({ CODEX_BIN: join(root, 'missing.exe') }, 'win32'), /CODEX_BIN/);
    const mac = join(root, 'Applications', 'Codex.app', 'Contents', 'Resources', 'codex');
    mkdirSync(join(mac, '..'), { recursive: true }); writeFileSync(mac, 'fixture', { mode: 0o755 });
    assert.equal(findCodex({ HOME: root, PATH: '' }, 'darwin'), mac);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('a Mac launcher with a minimal PATH finds the standalone CLI and skips unusable candidates', { skip: process.platform === 'win32' }, t => {
  const home = mkdtempSync(join(tmpdir(), 'landing discovery '));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const bin = join(home, '.local', 'bin');
  const standalone = join(bin, 'codex');
  mkdirSync(bin, { recursive: true });
  symlinkSync(process.execPath, standalone);
  const directory = join(home, 'codex');
  mkdirSync(directory);
  const disabled = join(directory, 'codex');
  writeFileSync(disabled, 'not executable', { mode: 0o644 });
  const env = { HOME: home, PATH: `${home}:${directory}:/usr/bin:/bin` };
  assert.equal(findCodex(env, 'darwin'), standalone);
  assert.throws(() => findCodex({ ...env, CODEX_BIN: directory }, 'darwin'), /CODEX_BIN/);
  assert.throws(() => findCodex({ ...env, CODEX_BIN: disabled }, 'darwin'), /CODEX_BIN/);
  assert.equal(findCodex({ ...env, CODEX_BIN: process.execPath }, 'darwin'), process.execPath);
});

test('setup separates installation readiness from quota and never starts a turn', async () => {
  for (const scenario of ['ready', 'low', 'blocked', 'missing', 'api-key', 'disconnected']) {
    const calls = []; let closed = false;
    const result = await doctor({ executable: () => 'fixture', rpcFactory: () => Object.assign(new EventEmitter(), {
      async initialize() { if (scenario === 'disconnected') throw new Error('offline'); },
      async request(method) {
        calls.push(method);
        if (method === 'account/read') return { account: { type: scenario === 'api-key' ? 'apiKey' : 'chatgpt' } };
        if (method === 'account/rateLimits/read') return scenario === 'missing' ? {} : { rateLimits: { limitId: 'codex', spendControlReached: scenario === 'blocked', primary: { usedPercent: scenario === 'low' ? 95 : 0, windowDurationMins: 300, resetsAt: Date.now() / 1000 + 3600 } } };
        throw new Error('Unexpected operation');
      },
      async close() { closed = true; }
    }) });
    assert.equal(result.ok, ['ready', 'low', 'blocked'].includes(scenario));
    assert.equal(result.canStart, scenario === 'ready');
    const checks = result.checks.join(' ');
    if (scenario === 'low') assert.match(checks, /5-hour window: 5% remaining .*reset (?!unknown).+Default pause threshold/);
    if (scenario === 'blocked') {
      assert.match(checks, /Codex reports an account limit/);
      assert.doesNotMatch(checks, /pause threshold|remaining/);
    }
    if (result.ok) assert.match(result.checks.join(' '), /Chat hooks and the Codex sandbox were not tested/);
    assert.equal(closed, true);
    assert.ok(calls.every(method => method.startsWith('account/')));
  }
});

test('setup listens from initialization and only trusts recovery requested after a denial', async () => {
  for (const phase of ['initialize', 'account/read', 'account/rateLimits/read']) {
    for (const allowed of [undefined, true]) {
      const rpc = new EventEmitter();
      const notify = method => {
        if (phase === method) rpc.emit('notification', { method: 'account/rateLimits/updated', params: { ordinaryUsageAllowed: false } });
      };
      rpc.initialize = async () => notify('initialize');
      rpc.request = async method => {
        notify(method);
        if (method === 'account/read') return { account: { type: 'chatgpt' } };
        assert.equal(method, 'account/rateLimits/read');
        return { ordinaryUsageAllowed: allowed, rateLimits: { primary: {
          usedPercent: 0, windowDurationMins: 300, resetsAt: Date.now() / 1000 + 300,
        } } };
      };
      rpc.close = async () => assert.equal(rpc.listenerCount('notification'), 0);
      const result = await doctor({ rpcFactory: () => rpc, executable: () => 'fixture' });
      assert.equal(result.ok, true, result.error);
      assert.equal(result.canStart, allowed === true && phase !== 'account/rateLimits/read', phase);
    }
  }
});

test('saved-task listing handles empty projects and keeps damaged entries visible', () => {
  const root = mkdtempSync(join(tmpdir(), 'landing-list-'));
  try {
    assert.deepEqual(listRuns(root), []);
    const store = new RunStore(root, 'first');
    store.save({ id: 'first', goal: 'resume this', status: 'paused', createdAt: '2026-01-01' });
    mkdirSync(join(root, '.soft-landing/runs/broken'));
    const runs = listRuns(root);
    assert.equal(runs.length, 2);
    assert.equal(runs.find(r => r.id === 'first').goal, 'resume this');
    assert.equal(runs.find(r => r.id === 'broken').status, 'unreadable');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('CLI reports unknown run IDs without creating saved tasks or starting Codex', () => {
  const root = mkdtempSync(join(tmpdir(), 'landing-missing-run-'));
  try {
    const cli = fileURLToPath(new URL('../src/cli.js', import.meta.url));
    const config = join(root, 'config.json');
    writeFileSync(config, '{}');
    for (const [command, ...options] of [['status'], ['resume'], ['resume', '--config', config]]) {
      const result = spawnSync(process.execPath, [cli, command, '--cwd', root, '--run', 'missing', ...options], {
        encoding: 'utf8',
        env: { ...process.env, CODEX_BIN: join(root, 'missing-codex') },
        windowsHide: true,
        timeout: 10000,
      });
      assert.equal(result.status, 1, result.stderr);
      assert.match(result.stderr, /No saved state for run missing.*status --list/);
      assert.equal(existsSync(join(root, '.soft-landing')), false);
    }
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('start rejects --run before opening Codex or replacing a saved task', () => {
  const root = mkdtempSync(join(tmpdir(), 'landing-start-'));
  try {
    const store = new RunStore(root, 'existing');
    const saved = { id: store.id, goal: 'original task', status: 'paused', threadId: 'original' };
    store.save(saved);
    const cli = fileURLToPath(new URL('../src/cli.js', import.meta.url));
    const result = spawnSync(process.execPath, [cli, 'start', '--cwd', root, '--run', store.id, '--prompt', 'new task'], {
      encoding: 'utf8',
      env: { ...process.env, CODEX_BIN: join(root, 'missing-codex') },
      windowsHide: true,
      timeout: 10000,
    });
    assert.equal(result.status, 1, result.stderr);
    assert.match(result.stderr, /start.*--run.*resume --run/);
    assert.deepEqual(store.load(), saved);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('CLI executes when invoked through a directory alias', () => {
  const root = mkdtempSync(join(tmpdir(), 'landing-cli-alias-'));
  try {
    const alias = join(root, 'aliased app');
    symlinkSync(fileURLToPath(new URL('..', import.meta.url)), alias, process.platform === 'win32' ? 'junction' : 'dir');
    const result = spawnSync(process.execPath, [join(alias, 'src/cli.js'), '--help'], { encoding: 'utf8', windowsHide: true, timeout: 10000 });
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /Usage:/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
