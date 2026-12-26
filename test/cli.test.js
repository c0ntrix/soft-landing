import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { main } from '../src/cli.js';
import { RunStore } from '../src/store.js';

const cli = fileURLToPath(new URL('../src/cli.js', import.meta.url));

function project(t) {
  const cwd = realpathSync(mkdtempSync(join(tmpdir(), 'soft landing CLI ')));
  t.after(() => rmSync(cwd, { force: true, recursive: true }));
  const saved = process.env.CODEX_BIN;
  process.env.CODEX_BIN = join(cwd, 'unavailable.exe');
  t.after(() => { if (saved === undefined) delete process.env.CODEX_BIN; else process.env.CODEX_BIN = saved; });
  const run = (...args) => {
    const result = spawnSync(process.execPath, [cli, ...args], {
      cwd, env: { CODEX_BIN: join(cwd, 'unavailable.exe'), SystemRoot: process.env.SystemRoot || '' },
      timeout: 10000, encoding: 'utf8', windowsHide: true,
    });
    assert.ifError(result.error);
    assert.equal(result.status, 0, result.stderr);
    return result.stdout.trim();
  };
  return { cwd, run };
}

test('ambiguous CLI input fails before opening Codex or locking a workspace', async t => {
  const { cwd } = project(t);
  const empty = join(cwd, 'empty task.md');
  writeFileSync(empty, '\ufeff \n');
  for (const [command, options, error] of [
    ['start', ['--prompt', 'one', '--prompt', 'two'], /--prompt only once/],
    ['start', ['--prompt', 'go', '--prompt-file', empty], /either --prompt or --prompt-file/],
    ['start', ['--prompt-file', empty], /file is empty/],
    ['start', ['--prompt', 'go', '--config='], /--config requires/],
    ['start', ['--prompt', 'go', '--cwd', cwd], /--cwd only once/],
    ['start', ['--prompt', ' '], /--prompt requires/],
    ['resume', ['--run', 'saved', '--prompt-file='], /--prompt-file requires/],
    ['status', ['--prompt', 'go'], /status does not accept/],
    ['status', ['--json', '--run', 'id', '--files'], /--json or --files/],
    ['unlock', ['--run', 'id'], /unlock does not accept/],
  ]) {
    await assert.rejects(main([command, '--cwd', cwd, ...options]), error);
  }
  await assert.rejects(main(['start', '--cwd=  ', '--prompt', 'go']), /--cwd requires/);
  assert.equal(existsSync(join(cwd, '.soft-landing')), false);
});

test('status --json returns a list even for zero or one tasks and an object for a named task', t => {
  const { cwd, run } = project(t);
  const list = () => JSON.parse(run('status', '--json'));
  assert.deepEqual(list(), []);
  assert.equal(existsSync(join(cwd, '.soft-landing')), false);
  const earlier = new RunStore(cwd, 'first');
  earlier.save({ goal: 'First task', status: 'paused', createdAt: '2026-01-02' });
  assert.deepEqual(list(), [{ id: 'first', goal: 'First task', status: 'paused' }]);
  new RunStore(cwd, 'second').save({ goal: 'Second task', createdAt: '2026-01-03', toolActivitySinceCheckpoint: true });
  const result = list();
  assert.deepEqual(result.map(r => r.id), ['second', 'first']);
  assert.match(result[0].checkpointWarning, /Tools ran after/);
  assert.deepEqual(JSON.parse(run('status', '--run', 'second', '--json')), result[0]);
});

test('a saved task changed after review must be reviewed again under the lock', async t => {
  const { cwd } = project(t);
  const store = new RunStore(cwd, 'review');
  store.save({ cwd, goal: 'First version', config: { mode: 'pause' }, status: 'paused', threadId: 'original' });
  const reviewed = store.load();
  store.save({ ...reviewed, goal: 'New goal', threadId: 'replacement' });
  const before = store.load();
  await assert.rejects(main(['resume', '--cwd', cwd, '--run', store.id], { reviewed }), /task changed.*Review/i);
  assert.equal(existsSync(join(cwd, '.soft-landing', 'controller.lock')), false);
  assert.deepEqual(store.load(), before);
});

test('CLI version and help use the package version without starting Codex', t => {
  const { run } = project(t);
  const { version } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  assert.equal(run('--version'), version);
  assert.ok(run('--help').startsWith('Soft Landing ' + version + '\n'));
});

test('another Codex home cannot read quota for or resume a saved task', t => {
  const { cwd } = project(t);
  const store = new RunStore(cwd, 'personal');
  const log = join(cwd, 'calls');
  const home = join(cwd, 'personal profile');
  store.save({ cwd, goal: 'Personal task', threadId: 'original', config: { mode: 'finish' }, status: 'paused', server: { codexHome: home } });
  const state = store.load();
  const fixture = new URL('./fixtures/task-server.js', import.meta.url);
  writeFileSync(join(cwd, 'app-server'), 'import(' + JSON.stringify(fixture.href) + ');\n');
  for (const command of ['limits', 'resume']) {
    for (const actual of ['', join(cwd, 'other profile')]) {
      writeFileSync(log, '');
      const result = spawnSync(process.execPath, [cli, command, '--run', store.id], {
        cwd, windowsHide: true, timeout: 10000, encoding: 'utf8',
        env: { CODEX_BIN: process.execPath, TEST_QUOTA_LOG: log, TEST_SERVER_HOME: actual, SystemRoot: process.env.SystemRoot || '' },
      });
      assert.ifError(result.error);
      assert.equal(result.status, 1, result.stderr);
      assert.match(result.stderr, /original profile.*CODEX_HOME/);
      assert.doesNotMatch(readFileSync(log, 'utf8'), /account\/|thread\/|turn\//);
      assert.deepEqual(store.load(), state);
    }
  }
});

test('a different reported Codex profile blocks setup, quota and a first task before any account request', t => {
  const { cwd } = project(t);
  const log = join(cwd, 'requests');
  const fixture = new URL('./fixtures/task-server.js', import.meta.url);
  writeFileSync(join(cwd, 'app-server'), 'import(' + JSON.stringify(fixture.href) + ');\n');
  for (const args of [['doctor', '--json'], ['limits'], ['start', '--prompt', 'Inspect the draft.']]) {
    writeFileSync(log, '');
    const result = spawnSync(process.execPath, [cli, ...args], {
      cwd, windowsHide: true, timeout: 10000, encoding: 'utf8',
      env: { CODEX_BIN: process.execPath, TEST_QUOTA_LOG: log, CODEX_HOME: join(cwd, 'A'),
        TEST_SERVER_HOME: join(cwd, 'B'), SystemRoot: process.env.SystemRoot || '' },
    });
    assert.ifError(result.error);
    assert.equal(result.status, args[0] === 'doctor' ? 2 : 1, result.stderr);
    assert.match(result.stdout + result.stderr, /original profile.*CODEX_HOME/);
    assert.equal(readFileSync(log, 'utf8'), 'initialize\n');
  }
});

test('damaged saved policy data cannot silently disable future warnings or quota blocks', async t => {
  const { cwd } = project(t);
  const store = new RunStore(cwd, 'policy');
  for (const monitor of [
    { expected: { 'codex/secondary': false } }, { ordinaryUsageBlocked: 'false' },
    { sent: { 'codex/primary': 'warning' } }, { sent: { 'codex/primary': { severity: 'warned' } } },
  ]) {
    store.save({ cwd, config: { mode: 'finish' }, monitor, status: 'paused', goal: 'Review' });
    const before = store.load();
    for (const cmd of ['limits', 'resume']) {
      await assert.rejects(main([cmd, '--cwd', cwd, '--run', store.id]), /Invalid saved quota windows/);
      assert.equal(existsSync(join(cwd, '.soft-landing', 'controller.lock')), false);
      assert.deepEqual(store.load(), before);
    }
  }
});
