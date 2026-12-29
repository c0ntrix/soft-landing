import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { main } from '#app/cli.js';
import { assertSameHome, mismatchedSetting } from '#app/profile.js';
import { RunStore } from '#app/store.js';

const cli = fileURLToPath(new URL('../src/cli.js', import.meta.url));

function project(t) {
  const cwd = realpathSync.native(mkdtempSync(join(tmpdir(), 'soft landing CLI ')));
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
    ['start', ['--prompt-file', join(cwd, 'missing.md')], /Task file not found.*missing\.md/],
    ['start', ['--prompt-file', cwd], /Task file must be a regular file/],
    ['start', ['--prompt', 'go', '--config='], /--config requires/],
    ['start', ['--prompt', 'go', '--thresholds='], /--thresholds requires/],
    ['start', ['--prompt', 'go', '--thresholds', '30/15', '--config', empty], /either --thresholds or --config/],
    ['limits', ['--thresholds', '30/15', '--run', 'saved'], /either limits --run or limits --thresholds/],
    ['limits', ['--thresholds', '30/15', '--thresholds', '20/10'], /--thresholds only once/],
    ['resume', ['--run', 'saved', '--thresholds', '30/15'], /resume does not accept --thresholds/],
    ['start', ['--prompt', 'go', '--cwd', cwd], /--cwd only once/],
    ['start', ['--prompt', ' '], /--prompt requires/],
    ['resume', ['--run', 'saved', '--prompt-file='], /--prompt-file requires/],
    ['status', ['--prompt', 'go'], /status does not accept/],
    ['status', ['--list', '--json'], /status --list on its own/],
    ['status', ['--list', '--run', 'id'], /status --list on its own/],
    ['status', ['--list', '--files'], /status --list on its own/],
    ['status', ['--list', '--summary'], /status --list on its own/],
    ['status', ['--list', '--share-preview'], /status --list on its own/],
    ['doctor', ['--list'], /doctor does not accept --list/],
    ['status', ['--json', '--run', 'id', '--files'], /--json or --files/],
    ['unlock', ['--run', 'id'], /unlock does not accept/],
  ]) {
    await assert.rejects(main([command, '--cwd', cwd, ...options]), error);
  }
  for (const pair of ['30/', '/10', '30//15', '30/1e1', '0x1e/15', '30/15junk', '30/-1', '101/20', '0/0', '10/20']) {
    await assert.rejects(main(['start', '--cwd', cwd, '--prompt', 'go', '--thresholds=' + pair]), /percentages/);
  }
  await assert.rejects(main(['start', '--cwd=  ', '--prompt', 'go']), /--cwd requires/);
  await assert.rejects(main(['status', '--cwd', join(cwd, 'typo')]), /Project folder not found\. Check the full path/);
  await assert.rejects(main(['status', '--cwd', empty]), /Choose a project folder/);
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

test('JSON lists prioritize recent work and count unresolved events without dumping the tool history', t => {
  const { cwd, run } = project(t);
  const tools = { build: { status: 'completed', command: 'private build' },
    review: { status: 'outcome-unknown', command: 'private review' } };
  const warnings = [{ status: 'accepted' }, { status: 'delivery-outcome-unknown' }];
  new RunStore(cwd, 'older').save({ createdAt: '2026-02-01', updatedAt: '2026-04-01', tools, warnings });
  new RunStore(cwd, 'legacy').save({ createdAt: '2026-01-01', checkpoint: { at: '2026-03-01' } });
  new RunStore(cwd, 'created').save({ createdAt: '2026-02-28' });
  new RunStore(cwd, 'undated').save({ createdAt: 'unknown' });
  const list = run('status', '--json');
  assert.doesNotMatch(list, /private|delivery-outcome-unknown/);
  const parsed = JSON.parse(list);
  assert.deepEqual(parsed.map(r => r.id), ['older', 'legacy', 'created', 'undated']);
  assert.equal(parsed[0].unknownActions, 1);
  assert.equal(parsed[0].unknownDeliveries, 1);
  const full = JSON.parse(run('status', '--run', 'older', '--json'));
  assert.deepEqual(full.tools, tools);
  assert.deepEqual(full.warnings, warnings);
});

test('CLI version and help use the package version without starting Codex', t => {
  const { run } = project(t);
  const { version } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  assert.equal(run('--version'), version);
  const help = run('--help');
  assert.ok(help.startsWith('Soft Landing ' + version + '\n'));
  assert.match(help, /replace --help with a command/i);
  assert.match(help, /node src\/cli\.js/);
  assert.match(help, /Use Soft Landing\. Save my place at each milestone\./);
  assert.ok(help.indexOf('  save [') < help.indexOf('  start --prompt'));
  assert.doesNotMatch(help, /checkpoint/i);
  assert.match(help, /--thresholds 30\/15/);
  assert.match(help, /\n  status --run ID --files/);
});

test('saved quota and resume accept only aliases of the same project folder', async t => {
  const { cwd: root } = project(t);
  const cwd = join(root, 'Café Santé');
  mkdirSync(cwd);
  const alias = join(root, 'original link'), other = join(root, 'other');
  const moved = join(cwd, 'moved link');
  const type = process.platform === 'win32' ? 'junction' : 'dir';
  mkdirSync(other);
  symlinkSync(cwd, alias, type);
  symlinkSync(other, moved, type);
  const fixture = new URL('./fixtures/task-server.js', import.meta.url);
  writeFileSync(join(root, 'app-server'), 'import(' + JSON.stringify(fixture.href) + ');\n');
  const log = join(root, 'calls');
  const store = new RunStore(cwd, 'saved');
  const paths = [[alias, true], [other, false], [moved, false], [join(root, 'missing'), false], ['.', false]];
  // Lexically this looks like cwd. On POSIX the link changes the parent.
  if (process.platform !== 'win32') paths.push([moved + '/..', false]);
  // On a sensitive volume these spellings can be independent, existing projects.
  for (const name of ['Café Santé'.normalize('NFD'), 'café santé']) {
    const path = join(root, name);
    const same = existsSync(path);
    if (!same) mkdirSync(path);
    paths.push([path, same]);
  }
  for (const [saved, same] of paths) {
    store.save({ cwd: saved, status: 'paused', goal: 'Draft', threadId: 'package-thread', config: { mode: 'finish' } });
    const before = store.load();
    assert.equal(mismatchedSetting({ cwd: saved, thread: {} }, { cwd }), same ? undefined : 'project folder');
    if (same) assertSameHome(saved, cwd);
    else assert.throws(() => assertSameHome(saved, cwd), /original profile/);
    for (const command of ['limits', 'resume']) {
      const args = [command, '--cwd', cwd, '--run', store.id];
      if (!same) {
        await assert.rejects(main(args), /does not match this workspace/);
        assert.deepEqual(store.load(), before);
        continue;
      }
      writeFileSync(log, '');
      const result = spawnSync(process.execPath, [cli, ...args], {
        cwd: root, windowsHide: true, timeout: 10000, encoding: 'utf8',
        env: { CODEX_BIN: process.execPath, TEST_QUOTA_LOG: log, SystemRoot: process.env.SystemRoot || '' },
      });
      assert.ifError(result.error);
      assert.equal(result.status, 0, result.stderr);
      if (command === 'limits') {
        assert.deepEqual(store.load(), before);
        assert.doesNotMatch(readFileSync(log, 'utf8'), /thread\/|turn\//);
      } else {
        assert.equal(store.load().status, 'turn-completed');
        assert.equal(store.load().cwd, cwd);
        assert.match(readFileSync(log, 'utf8'), /thread\/resume/);
      }
    }
  }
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

function accountFixture(t) {
  const { cwd, run } = project(t);
  const log = join(cwd, 'requests');
  const fixture = new URL('./fixtures/task-server.js', import.meta.url);
  writeFileSync(join(cwd, 'app-server'), 'import(' + JSON.stringify(fixture.href) + ');\n');
  const original = { TEST_USER_ID: 'person-one', TEST_ACCOUNT_ID: 'workspace-one' };
  function invoke(args, identity) {
    writeFileSync(log, '');
    const result = spawnSync(process.execPath, [cli, ...args], {
      cwd, windowsHide: true, timeout: 10000, encoding: 'utf8',
      env: { CODEX_BIN: process.execPath, TEST_QUOTA_LOG: log, ...identity, SystemRoot: process.env.SystemRoot || '' },
    });
    assert.ifError(result.error);
    return result;
  }
  return { cwd, run, log, original, invoke };
}

test('a signed-out CLI resume reports unsaved instructions and preserves existing guidance', t => {
  const { cwd, log, invoke } = accountFixture(t);
  const store = new RunStore(cwd, 'held');
  store.save({
    cwd, status: 'waiting-for-budget', goal: 'Queue the review.', config: { mode: 'finish' },
    pendingResumePrompt: 'Keep my title.',
  });
  const saved = store.load();
  const args = ['resume', '--run', store.id];
  const note = 'Review already queued. Do not send it again.';
  writeFileSync(join(cwd, 'note.txt'), note);
  for (const extra of [['--prompt', note], ['--prompt-file', 'note.txt'], []]) {
    const result = invoke([...args, ...extra], { TEST_SIGNED_OUT: '1' });
    assert.equal(result.status, 1, result.stderr);
    assert.match(result.stderr, /ChatGPT login required/);
    if (extra.length) assert.match(result.stderr, /did not save or send your instructions.*status --run held --summary/i);
    else assert.doesNotMatch(result.stderr, /your instructions/);
    assert.doesNotMatch(result.stdout + result.stderr, /Task saved|Review already queued/);
    assert.equal(readFileSync(log, 'utf8'), 'initialize\ninitialized\naccount/read\n');
    assert.deepEqual(store.load(), saved);
  }
});

test('live quota previews see a denial during initialization without modifying the saved task', t => {
  const { cwd, run, log, original, invoke } = accountFixture(t);
  const start = invoke(['start', '--prompt', 'Review the draft.'], original);
  assert.equal(start.status, 0, start.stderr);
  const [task] = JSON.parse(run('status', '--json'));
  const store = new RunStore(cwd, task.id);
  const saved = store.load();
  // Match the fixture's reported home so this tests the actual denial.
  const denied = { ...original, CODEX_HOME: cwd, TEST_SERVER_HOME: cwd };
  for (const args of [['limits'], ['limits', '--run', task.id]]) {
    const preview = invoke(args, denied);
    assert.equal(preview.status, 2, preview.stderr);
    assert.match(preview.stdout, /Ordinary usage is blocked/);
    assert.doesNotMatch(preview.stdout, /check passed/);
    assert.doesNotMatch(readFileSync(log, 'utf8'), /thread\/|turn\//);
    assert.deepEqual(store.load(), saved);
  }
  const setup = JSON.parse(invoke(['doctor', '--json'], denied).stdout);
  assert.equal(setup.ok, true);
  assert.equal(setup.canStart, false);
});

test('a process exit during the first quota read preserves both user and denial across restarts', t => {
  const { cwd, run, log, original, invoke } = accountFixture(t);
  const start = invoke(['start', '--prompt', 'Review the draft.'], { ...original, TEST_DISCONNECT_ON_DENIAL: '1' });
  assert.equal(start.status, 1, start.stderr);
  assert.match(start.stderr, /disconnected/);
  const [task] = JSON.parse(run('status', '--json'));
  const store = new RunStore(cwd, task.id);
  const saved = store.load();
  assert.ok(saved.loginOwner);
  assert.equal(saved.monitor.ordinaryUsageBlocked, true);
  const args = ['resume', '--run', task.id];
  assert.match(invoke(args, { ...original, TEST_USER_ID: 'person-two' }).stderr, /original ChatGPT account/);
  assert.deepEqual(store.load(), saved);
  assert.match(invoke(args, original).stderr, /No safe start/);
  assert.doesNotMatch(readFileSync(log, 'utf8'), /thread\/|turn\//);
});

test('switching ChatGPT users or workspaces in one profile cannot unlock a saved task', t => {
  const { cwd, run, log, original, invoke } = accountFixture(t);
  const start = () => invoke(['start', '--prompt', 'Inspect the draft.'], original);
  assert.equal(start().status, 0);
  const [task] = JSON.parse(run('status', '--json'));
  const store = new RunStore(cwd, task.id);
  const state = store.load();
  assert.doesNotMatch(JSON.stringify(state), /person-one|workspace-one/);
  assert.equal(start().status, 0);
  const other = JSON.parse(run('status', '--json')).find(row => row.id !== task.id);
  const second = new RunStore(cwd, other.id).load();
  assert.notEqual(state.loginOwner, second.loginOwner);
  assert.notEqual(state.quotaOwner, second.quotaOwner);
  state.monitor.ordinaryUsageBlocked = true;
  store.save(state);
  for (const command of ['limits', 'resume']) {
    const args = [command, '--run', task.id];
    for (const changed of [{ TEST_USER_ID: 'person-two' }, { TEST_ACCOUNT_ID: 'workspace-two' },
      { TEST_USER_ID: undefined }, { TEST_ACCOUNT_ID: undefined }]) {
      const result = invoke(args, { ...original, ...changed });
      assert.equal(result.status, 1, result.stderr);
      assert.match(result.stderr, /original ChatGPT account/);
      assert.doesNotMatch(result.stdout + result.stderr, /person-one|workspace-one|person-two|workspace-two/);
      assert.doesNotMatch(readFileSync(log, 'utf8'), /thread\/|turn\//);
      assert.deepEqual(store.load(), state);
    }
    state.monitor.ordinaryUsageBlocked = false;
    store.save(state);
    assert.equal(invoke(args, original).status, 0);
    if (command === 'limits') {
      assert.doesNotMatch(readFileSync(log, 'utf8'), /thread\/|turn\//);
      state.monitor.ordinaryUsageBlocked = true;
      store.save(state);
    }
  }
});

test('a different reported Codex profile blocks setup, quota and a first task before any account request', t => {
  const { cwd } = project(t);
  const log = join(cwd, 'requests');
  const fixture = new URL('./fixtures/task-server.js', import.meta.url);
  writeFileSync(join(cwd, 'app-server'), 'import(' + JSON.stringify(fixture.href) + ');\n');
  for (const args of [['doctor', '--json'], ['limits'], ['start', '--prompt', 'Inspect the draft.']]) {
    for (const profile of [{ CODEX_HOME: join(cwd, 'A') }, { HOME: cwd, USERPROFILE: cwd }]) {
      writeFileSync(log, '');
      const result = spawnSync(process.execPath, [cli, ...args], {
        cwd, windowsHide: true, timeout: 10000, encoding: 'utf8',
        env: { CODEX_BIN: process.execPath, TEST_QUOTA_LOG: log, ...profile,
          TEST_SERVER_HOME: join(cwd, 'B'), SystemRoot: process.env.SystemRoot || '' },
      });
      assert.ifError(result.error);
      assert.equal(result.status, args[0] === 'doctor' ? 2 : 1, result.stderr);
      assert.match(result.stdout + result.stderr, /original profile.*CODEX_HOME/);
      assert.equal(readFileSync(log, 'utf8'), 'initialize\n');
    }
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

test('doctor distinguishes a usage block from a low quota without another request', t => {
  const { cwd, log, original, invoke } = accountFixture(t);
  const denied = { ...original, CODEX_HOME: cwd, TEST_SERVER_HOME: cwd };
  const setup = invoke(['doctor'], denied);
  assert.equal(setup.status, 0, setup.stderr);
  assert.match(setup.stdout, /Ordinary usage is blocked until Codex confirms recovery/);
  assert.doesNotMatch(setup.stdout, /Insufficient quota|Enough quota|Ready for/);
  assert.match(setup.stdout, /New Codex tasks are on hold/);
  assert.equal(readFileSync(log, 'utf8'), 'initialize\ninitialized\naccount/read\naccount/rateLimits/read\n');
});
