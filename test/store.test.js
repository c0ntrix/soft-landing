import test from 'node:test';
import assert from 'node:assert/strict';
import fs, { mkdtempSync, mkdirSync, symlinkSync, readFileSync, writeFileSync, rmSync, existsSync, readdirSync, statSync } from 'node:fs';
import childProcess, { spawnSync } from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { RunStore, acquireLock, unlock, atomicJson, snapshot, compareCheckpointFiles, savePortable } from '#app/store.js';
import { bindProject } from '#app/inputs.js';
import { listRuns } from '#app/runs.js';
import { gitFixture } from './git-fixture.js';

export const cp = { goal: 'test', completed: ['one'], files: ['file.txt'], tests: ['verified'], open: ['two'], uncertain: [], nextStep: 'two' };
function workspace(t) {
  const cwd = mkdtempSync(join(tmpdir(), 'landing-storage-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  return cwd;
}

test('a beta 1 quota retry checks the latest journaled turn without rewriting the task', t => {
  const cwd = workspace(t);
  for (const status of ['completed', 'failed', 'interrupted', 'lost']) {
    const store = new RunStore(cwd, status);
    store.save({ cwd, status: 'waiting-for-budget', threadId: 'thread', lastTurnId: 'previous',
      monitor: { sent: {}, expected: {} } });
    store.event('item/completed', { text: 'X'.repeat(70000) });
    store.event('turn-start-requested', { threadId: 'thread' });
    if (status !== 'lost') store.event('turn/completed', { id: 'previous', status });
    else store.event('failure', { message: 'Disconnected' });
    store.event('thresholds', []);
    const file = join(store.dir, 'state.json');
    const before = readFileSync(file);
    const state = store.load();
    assert.equal(Boolean(state.historyIncomplete), status !== 'completed');
    assert.equal(Boolean(state.startPending), status === 'lost');
    assert.equal(state.legacyRetry, undefined);
    assert.deepEqual(readFileSync(file), before);
    fs.appendFileSync(join(store.dir, 'events.jsonl'), '{"type":');
    assert.equal(store.load().legacyRetry, true);
  }
});

test('managed task locking seeds private ignore rules and never edits existing rules', t => {
  const cwd = workspace(t);
  const git = gitFixture(t, cwd);
  if (!git) return;
  const root = join(cwd, '.soft-landing');
  const projectRules = join(cwd, '.gitignore');
  const privateRules = join(root, '.gitignore');
  writeFileSync(projectRules, 'other.tmp\n');
  assert.deepEqual(listRuns(cwd), []);
  assert.equal(existsSync(root), false);
  const lock = acquireLock(cwd);
  const store = new RunStore(cwd);
  store.checkpoint(cp, { cwd });
  store.event('test', { message: 'private' });
  assert.equal(readFileSync(privateRules, 'utf8'), '*\n');
  const add = git('add', '--dry-run', '.');
  assert.equal(add.status, 0, add.stderr);
  assert.match(add.stdout, /\.gitignore/);
  assert.doesNotMatch(add.stdout, /\.soft-landing/);
  lock.release();
  writeFileSync(privateRules, 'custom rules\n');
  const second = acquireLock(cwd);
  const other = new RunStore(cwd);
  other.event('start', { text: 'private' });
  other.checkpoint(cp, { cwd });
  second.release();
  assert.equal(readFileSync(privateRules, 'utf8'), 'custom rules\n');
  assert.equal(readFileSync(projectRules, 'utf8'), 'other.tmp\n');
  const custom = git('add', '--dry-run', '.');
  assert.equal(custom.status, 0, custom.stderr);
  assert.doesNotMatch(custom.stdout, /state\.json|events\.jsonl|checkpoint-.*\.json/);
  assert.equal(readFileSync(join(other.dir, '.gitignore'), 'utf8'), '*\n');
});

test('portable records stay out of routine Git adds even with custom parent rules', t => {
  const cwd = workspace(t);
  const git = gitFixture(t, cwd);
  if (!git) return;
  const root = join(cwd, '.soft-landing');
  mkdirSync(root);
  const rules = join(root, '.gitignore');
  writeFileSync(rules, '*.log\n');
  const { id } = savePortable(bindProject(cwd), cp);
  assert.equal(readFileSync(rules, 'utf8'), '*.log\n');
  assert.equal(readFileSync(join(root, 'runs', id, '.gitignore'), 'utf8'), '*\n');
  const add = git('add', '--dry-run', '.');
  assert.equal(add.status, 0, add.stderr);
  assert.match(add.stdout, /\.soft-landing\/\.gitignore/);
  assert.doesNotMatch(add.stdout, /portable-|state\.json|notes\.txt/);
  assert.equal(git('check-ignore', '--quiet', `.soft-landing/runs/${id}/notes.txt`).status, 0);
});

test('managed saves distinguish branches at the same commit without storing their names', t => {
  const cwd = workspace(t);
  const command = gitFixture(t, cwd);
  if (!command) return;
  const git = (...args) => {
    const result = command(...args);
    assert.equal(result.status, 0, result.stderr);
    return result.stdout.trim();
  };
  git('symbolic-ref', 'HEAD', 'refs/heads/private-base');
  assert.equal(snapshot(cwd).branchId, undefined);
  const commit = () => git('-c', 'user.name=Test', '-c', 'user.email=test@example.invalid',
    'commit', '--allow-empty', '--quiet', '-m', 'Example');
  commit();
  const base = snapshot(cwd);
  git('checkout', '-qb', 'private-branch');
  git('branch', '--set-upstream-to=private-base');
  const other = snapshot(cwd);
  assert.match(base.branchId, /^[a-f0-9]{64}$/);
  assert.match(other.branchId, /^[a-f0-9]{64}$/);
  assert.notEqual(other.branchId, base.branchId);
  assert.equal(other.head, base.head);
  assert.equal(other.git, base.git);
  assert.doesNotMatch(JSON.stringify([other, base]), /private-/);
  commit();
  assert.equal(snapshot(cwd).branchId, other.branchId);
  git('checkout', '--quiet', '--detach');
  assert.equal(snapshot(cwd).branchId, 'detached');
  assert.equal(savePortable(bindProject(cwd), cp).checkpoint.actualState.branchId, undefined);
});

test('Git ref bytes stay distinct and ambiguous output cannot establish a branch', t => {
  const cwd = workspace(t);
  const id = 'a'.repeat(40);
  let head;
  const probe = t.mock.method(childProcess, 'spawnSync', (_, args) => args.includes('status')
    ? { status: 0, stdout: Buffer.alloc(0) } : head);
  syncBuiltinESMExports();
  try {
    const read = (ref, stderr = '') => {
      head = { status: 0, stderr, stdout: id + '\r\n' + ref + '\r\n' };
      return snapshot(cwd);
    };
    const first = read('refs/heads/\xff');
    assert.match(first.branchId, /^[a-f0-9]{64}$/);
    assert.notEqual(first.branchId, read('refs/heads/\xfe').branchId);
    assert.equal(read('refs/heads/example', 'ambiguous').branchId, undefined);
    const tag = read('refs/tags/HEAD', 'ambiguous');
    assert.equal(tag.head, null);
    assert.equal(tag.branchId, undefined);
  } finally { probe.mock.restore(); syncBuiltinESMExports(); }
});

test('large git snapshots end after a complete path and flag truncation for resume', t => {
  const cwd = workspace(t);
  if (!gitFixture(t, cwd)) return;
  for (let i = 0; i < 200; i++) writeFileSync(join(cwd, `part-${i}-${'x'.repeat(84)}.txt`), '');
  const { git } = snapshot(cwd);
  assert.match(git, /^(\?\? part-\d+-x{84}\.txt\r?\n)+\[Git status truncated/);
  assert.ok(Buffer.byteLength(git) < 17 * 1024);
});

test('a successful Git status with warnings cannot look clean or expose raw diagnostics', t => {
  const cwd = workspace(t);
  const probe = t.mock.method(childProcess, 'spawnSync', (_, args) => args.includes('status')
    ? { status: 0, stdout: Buffer.alloc(0), stderr: Buffer.from('warning: could not open directory private/') }
    : { status: 0, stdout: 'abc123\n' });
  syncBuiltinESMExports();
  try {
    const { git, head } = snapshot(cwd);
    assert.match(git, /Git status.*incomplete/);
    assert.doesNotMatch(git, /private/);
    assert.equal(head, 'abc123');
  } finally { probe.mock.restore(); syncBuiltinESMExports(); }
});

test('Git probes share a deadline and timeouts preserve file fingerprints and completed observations', t => {
  const cwd = workspace(t);
  writeFileSync(join(cwd, 'file.txt'), 'saved');
  const timedOut = { error: { code: 'ETIMEDOUT' }, stdout: Buffer.from('partial data') };
  let now = 0, elapsed = 500, status = timedOut;
  t.mock.method(performance, 'now', () => now);
  const git = t.mock.method(childProcess, 'spawnSync', (command, args, options) => {
    assert.equal(command, 'git');
    assert.equal(options.killSignal, 'SIGKILL');
    if (args.includes('status')) {
      assert.equal(options.timeout, 1500);
      now += elapsed;
      return status;
    }
    assert.deepEqual(args, ['rev-parse', 'HEAD', '--symbolic-full-name', 'HEAD']);
    assert.equal(options.timeout, 1000);
    return timedOut;
  });
  syncBuiltinESMExports();
  try {
    const first = snapshot(cwd, cp.files);
    assert.equal(git.mock.callCount(), 1);
    assert.match(first.git, /Git status timed out/);
    assert.doesNotMatch(first.git, /partial data/);
    assert.equal(first.head, null);
    assert.match(first.files['file.txt'].sha256, /^[a-f0-9]{64}$/);

    status = { status: 0, stdout: Buffer.from('?? file.txt\n') };
    const second = snapshot(cwd, cp.files);
    assert.equal(git.mock.callCount(), 3);
    assert.match(second.git, /^\?\? file\.txt\n\[Git snapshot timed out.*HEAD/);
    assert.equal(second.head, null);
    assert.deepEqual(second.files, first.files);

    elapsed = 1500;
    assert.equal(snapshot(cwd, cp.files).git, second.git);
    assert.equal(git.mock.callCount(), 4, 'zero timeout would disable the deadline');
  } finally { git.mock.restore(); syncBuiltinESMExports(); }
});

test('lock setup cleans up after errors and stays exclusive on volumes without hard links', t => {
  const cwd = workspace(t);
  let denyRules = true;
  const links = t.mock.method(fs, 'linkSync', (_, target) => {
    const code = denyRules && target.endsWith('.gitignore') ? 'EIO' : 'ENOTSUP';
    throw Object.assign(new Error(code), { code });
  });
  syncBuiltinESMExports();
  try {
    assert.throws(() => acquireLock(cwd), /EIO/);
    assert.deepEqual(readdirSync(join(cwd, '.soft-landing')), []);
    denyRules = false;
    const lock = acquireLock(cwd);
    assert.throws(() => acquireLock(cwd), /locked/);
    lock.release();
  } finally { links.mock.restore(); syncBuiltinESMExports(); }
});

test('an interrupted ignore file copy blocks new runs until the private rules are repaired', t => {
  const cwd = workspace(t);
  const root = join(cwd, '.soft-landing');
  const rules = join(root, '.gitignore');
  const child = spawnSync(process.execPath, ['--input-type=module', '--eval', `
    import fs from 'node:fs';
    import { syncBuiltinESMExports } from 'node:module';
    import { acquireLock } from ${JSON.stringify(import.meta.resolve('#app/store.js'))};
    fs.linkSync = () => { throw Object.assign(new Error('No hard links'), { code: 'ENOTSUP' }); };
    const copy = fs.copyFileSync;
    fs.copyFileSync = (source, target, flags) => {
      if (!target.endsWith('.gitignore')) return copy(source, target, flags);
      fs.openSync(target, 'wx');
      process.exit(17); // Exit after exclusive creation, before copying the rule.
    };
    syncBuiltinESMExports();
    acquireLock(process.cwd());
  `], { cwd, encoding: 'utf8', windowsHide: true, timeout: 10000 });
  assert.equal(child.status, 17, child.stderr);
  unlock(cwd);
  assert.throws(() => acquireLock(cwd), /\.soft-landing\/\.gitignore/);
  assert.equal(existsSync(join(root, 'controller.lock')), false);
  assert.equal(readFileSync(rules, 'utf8'), '');
  // A copy may have allocated the destination size before writing its bytes.
  fs.truncateSync(rules, 2);
  assert.throws(() => acquireLock(cwd), /\.soft-landing\/\.gitignore/);
  assert.deepEqual(readFileSync(rules), Buffer.alloc(2));
  writeFileSync(rules, '*');
  acquireLock(cwd).release();
  assert.equal(readFileSync(rules, 'utf8'), '*');
});

test('a process exit during lock update leaves a complete owner record for manual unlock', t => {
  const cwd = workspace(t);
  const child = spawnSync(process.execPath, ['--input-type=module', '--eval', `
    import fs from 'node:fs';
    import { syncBuiltinESMExports } from 'node:module';
    import { acquireLock } from ${JSON.stringify(import.meta.resolve('#app/store.js'))};
    const lock = acquireLock(process.cwd());
    fs.writeFileSync = target => {
      if (typeof target === 'number') fs.writeSync(target, '{"pid":');
      else fs.truncateSync(target);
      process.exit(17);
    };
    syncBuiltinESMExports();
    lock.update(12345);
  `], { cwd, encoding: 'utf8', windowsHide: true, timeout: 10000 });
  assert.equal(child.status, 17, child.stderr);
  const saved = JSON.parse(readFileSync(join(cwd, '.soft-landing/controller.lock'), 'utf8'));
  assert.equal(saved.pid, child.pid);
  assert.equal(saved.childPid, null);
  assert.throws(() => acquireLock(cwd), /locked/);
  unlock(cwd);
  acquireLock(cwd).release();
});

function interceptUnlink(t, before) {
  const remove = fs.unlinkSync;
  const mock = t.mock.method(fs, 'unlinkSync', path => { before(path); remove(path); });
  syncBuiltinESMExports();
  t.after(() => { mock.mock.restore(); syncBuiltinESMExports(); });
}

for (const step of ['publish', 'release', 'unlock']) {
  test(`brief sharing conflicts during lock ${step} leave the next task free to start`, t => {
    const cwd = workspace(t);
    const root = join(cwd, '.soft-landing');
    const file = join(root, 'controller.lock');
    let failure;
    interceptUnlink(t, path => {
      if (!failure || !(step === 'publish' ? path.startsWith(file + '.') : path === file)) return;
      const code = failure;
      failure = null;
      throw Object.assign(new Error(code), { code });
    });
    for (const code of ['EPERM', 'EACCES', 'EBUSY']) {
      failure = code;
      if (step === 'unlock') {
        atomicJson(file, { pid: null, childPid: null });
        unlock(cwd);
      } else acquireLock(cwd).release();
      assert.equal(failure, null, code);
      acquireLock(cwd).release();
      assert.deepEqual(readdirSync(root), ['.gitignore']);
    }
  });
}

test('lock deletion retries recheck ownership, including legacy locks without tokens', t => {
  const cwd = workspace(t);
  const file = join(cwd, '.soft-landing/controller.lock');
  const previous = acquireLock(cwd);
  let replacement;
  interceptUnlink(t, path => {
    if (path !== file || !replacement) return;
    atomicJson(file, replacement);
    replacement = null;
    throw Object.assign(new Error('busy'), { code: 'EBUSY' });
  });
  replacement = { pid: process.pid, token: 'new-owner' };
  previous.release();
  assert.equal(JSON.parse(readFileSync(file, 'utf8')).token, 'new-owner');

  atomicJson(file, { pid: null, childPid: null });
  replacement = { pid: null, childPid: process.pid };
  assert.throws(() => unlock(cwd), /ownership|alive/);
  assert.equal(JSON.parse(readFileSync(file, 'utf8')).childPid, process.pid);
});

test('release bounds sharing retries and reports other failures immediately', t => {
  const cwd = workspace(t);
  const lock = acquireLock(cwd);
  let attempts, code;
  interceptUnlink(t, () => {
    attempts++;
    throw Object.assign(new Error(code), { code });
  });
  t.mock.method(Atomics, 'wait', () => 'timed-out');
  for (code of ['EACCES', 'EIO']) {
    attempts = 0;
    assert.throws(lock.release, { code });
    assert.equal(attempts, code === 'EACCES' ? 6 : 1);
    assert.ok(existsSync(join(cwd, '.soft-landing/controller.lock')));
  }
});

test('a previous owner cannot update or release a replacement lock', t => {
  const cwd = workspace(t);
  const previous = acquireLock(cwd);
  rmSync(join(cwd, '.soft-landing/controller.lock'));
  const current = acquireLock(cwd);
  assert.throws(() => previous.update(process.pid), /ownership/);
  previous.release();
  assert.throws(() => acquireLock(cwd), /locked/);
  current.release();
  assert.deepEqual(readdirSync(join(cwd, '.soft-landing')), ['.gitignore']);
});

test('a live store cannot write through a new owner or a copy of the original storage', t => {
  for (const replacement of ['other lock', 'copied folder']) {
    const cwd = workspace(t);
    const root = join(cwd, '.soft-landing');
    const lock = acquireLock(cwd);
    const store = new RunStore(cwd).guard(lock);
    store.checkpoint(cp, { cwd, goal: 'first' });
    const copy = join(cwd, 'backup');
    fs.renameSync(root, copy);
    assert.throws(() => store.save({ goal: 'second' }), /lock ownership/);
    assert.equal(existsSync(root), false);
    if (replacement === 'copied folder') fs.cpSync(copy, root, { recursive: true });
    else acquireLock(cwd);
    const before = readFileSync(join(root, 'controller.lock'));
    assert.throws(() => store.event('tool', { text: 'private' }), /lock ownership/);
    assert.throws(() => store.checkpoint(cp, { cwd }), /lock ownership/);
    lock.release();
    assert.deepEqual(readFileSync(join(root, 'controller.lock')), before);
    assert.equal(existsSync(join(store.dir, 'events.jsonl')), false);
  }
});

test('a missing ignore rule is restored but a missing or replaced active run stops writes', t => {
  const cwd = workspace(t);
  const lock = acquireLock(cwd);
  t.after(() => lock.release());
  const store = new RunStore(cwd).guard(lock);
  store.save({ cwd, goal: 'first' });
  const file = join(store.dir, '.gitignore');
  rmSync(file);
  store.event('test', { text: 'private' });
  assert.equal(readFileSync(file, 'utf8'), '*\n');
  const resumed = new RunStore(cwd, store.id).guard(lock);
  assert.equal(resumed.load().goal, 'first');
  fs.renameSync(store.dir, join(cwd, 'backup'));
  assert.throws(() => store.save({ goal: 'later' }), /run folder changed/);
  assert.equal(existsSync(store.dir), false);
  mkdirSync(store.dir);
  assert.throws(() => resumed.event('test', { text: 'private' }), /run folder changed/);
  assert.deepEqual(readdirSync(store.dir), []);
});

test('duplicate saved guidance cannot drop a restriction from a managed task', t => {
  const cwd = workspace(t);
  const store = new RunStore(cwd, 'managed');
  store.save({ cwd, pendingResumePrompt: 'Private restriction.' });
  const file = join(store.dir, 'state.json');
  const damaged = readFileSync(file, 'utf8').replace('"Private restriction."', '"Private restriction.", "pendingResumePr\\u006fmpt":""');
  writeFileSync(file, damaged);
  assert.throws(() => store.load(), /Invalid JSON in state\.json.*checkpoint-\*\.json and events\.jsonl/);
  assert.doesNotMatch(listRuns(cwd)[0].error, /Private restriction/);
});

test('a damaged or live child lock is preserved for manual inspection', t => {
  const cwd = workspace(t);
  const file = join(cwd, '.soft-landing/controller.lock');
  atomicJson(file, { pid: null, childPid: process.pid });
  assert.throws(() => unlock(cwd), /alive/);
  for (const damaged of ['', '{"pid":', '{"pid":"invalid"}', '{"pid":123,"pid":null}']) {
    writeFileSync(file, damaged);
    assert.throws(() => unlock(cwd), /controller and app-server stopped/);
    assert.equal(readFileSync(file, 'utf8'), damaged);
  }
});

test('failed state publication leaves the committed checkpoint selected and cleans up temporary files', t => {
  const cwd = workspace(t);
  const store = new RunStore(cwd);
  const state = { id: store.id, cwd };
  store.checkpoint(cp, state);
  const before = store.load();
  state.unserializable = 1n;
  assert.throws(() => store.checkpoint({ ...cp, nextStep: 'uncommitted step' }, state), /BigInt/);
  assert.deepEqual(store.load(), before);
  assert.equal(state.checkpointFile, before.checkpointFile);
  assert.deepEqual(state.checkpoint, before.checkpoint);
  assert.ok(readdirSync(store.dir).every(file => !file.endsWith('.tmp')));
});

test('a torn journal retains every byte and isolates the next events with one recovery notice', t => {
  const cwd = workspace(t);
  const store = new RunStore(cwd);
  const file = join(store.dir, 'events.jsonl');
  store.event('item/started', { id: 'tool' });
  // An interrupted write can stop partway through a UTF-8 character.
  fs.appendFileSync(file, Buffer.from('{"type":"item/completed","data":"€').subarray(0, -1));
  const before = readFileSync(file);
  const reopened = new RunStore(cwd, store.id);
  const rules = join(store.dir, '.gitignore');
  const rule = readFileSync(rules);
  const reads = t.mock.method(fs, 'readSync');
  const wholeFile = t.mock.method(fs, 'readFileSync', path => {
    assert.equal(path, rules, 'Only the private ignore rule may be read in full');
    return rule;
  });
  syncBuiltinESMExports();
  try {
    reopened.event('resume-inspection', { head: null });
    assert.equal(reads.mock.callCount(), 1);
    assert.deepEqual(reads.mock.calls[0].arguments.slice(2), [0, 1, before.length - 1]);
  } finally { reads.mock.restore(); wholeFile.mock.restore(); syncBuiltinESMExports(); }
  reopened.event('thread-resumed', { threadId: 'old' });
  const after = readFileSync(file);
  assert.deepEqual(after.subarray(0, before.length), before);
  const lines = after.subarray(before.length).toString().split('\n');
  assert.equal(lines.shift(), '');
  assert.equal(lines.pop(), '');
  const events = lines.map(line => JSON.parse(line));
  assert.deepEqual(events.map(event => event.type), ['journal-recovery', 'resume-inspection', 'thread-resumed']);
  assert.equal(events[0].data.previousBytes, before.length);
  assert.match(events[0].data.message, /incomplete/);
  assert.deepEqual(events[1].data, { head: null });
});

test('journal recovery refuses linked files without changing their targets', { skip: process.platform === 'win32' }, t => {
  const cwd = workspace(t);
  const store = new RunStore(cwd);
  mkdirSync(store.dir, { recursive: true });
  const original = join(cwd, 'original');
  const file = join(store.dir, 'events.jsonl');
  writeFileSync(original, 'untouched');
  for (const link of [symlinkSync, fs.linkSync]) {
    link(original, file);
    assert.throws(() => store.event('resume-inspection', {}), /unlinked events\.jsonl/);
    assert.equal(readFileSync(original, 'utf8'), 'untouched');
    rmSync(file);
  }
});

test('journal recovery never rewrites read-only files', { skip: process.platform === 'win32' || process.getuid?.() === 0 }, t => {
  const cwd = workspace(t);
  const store = new RunStore(cwd);
  mkdirSync(store.dir, { recursive: true });
  const file = join(store.dir, 'events.jsonl');
  writeFileSync(file, 'torn', { mode: 0o400 });
  assert.throws(() => store.event('resume-inspection', {}), { code: 'EACCES' });
  assert.equal(readFileSync(file, 'utf8'), 'torn');
  assert.equal(statSync(file).mode & 0o777, 0o400);
});

test('invalid saved records stay isolated and cannot select another run', t => {
  const cwd = workspace(t);
  new RunStore(cwd, 'good').save({ id: 'good', goal: 'keep', status: 'paused', cwd: 'prior project path' });
  const broken = new RunStore(cwd, 'broken');
  mkdirSync(broken.dir);
  assert.throws(() => broken.load(), /checkpoint-\*\.json and events\.jsonl/);
  for (const value of [
    null, {}, { id: 'good' }, { id: 'broken', goal: [] }, { id: 'broken', createdAt: 123 },
    { id: 'broken', checkpoint: { files: [null] } }, { id: 'broken', warnings: [null] }, { id: 'broken', tools: [] },
    { id: 'broken', incompleteTurnIds: 'old' }, { id: 'broken', incompleteTurnIds: [17] },
    { id: 'broken', pendingHistoryTurnId: 7 }, { id: 'broken', pendingHistoryTurnId: '  ' },
    { id: 'broken', pendingHistoryGap: 'yes' },
    { id: 'broken', laterTurnIds: 'old' }, { id: 'broken', laterTurnIds: [' '] }, { id: 'broken', laterTurnIds: [null] },
    { id: 'broken', preStartTurnIds: [null] }, { id: 'broken', priorOutcome: 'unknown' },
    { id: 'broken', startAfterTurnId: {} },
  ]) {
    writeFileSync(join(broken.dir, 'state.json'), JSON.stringify(value));
    assert.throws(() => broken.load(), /run broken.*checkpoint-\*\.json and events\.jsonl/);
    const tasks = listRuns(cwd);
    assert.deepEqual(tasks.map(task => task.id).sort(), ['broken', 'good']);
    assert.equal(tasks.find(task => task.id === 'broken').status, 'unreadable');
    assert.equal(tasks.find(task => task.id === 'good').goal, 'keep');
  }
});

test('controller paths refuse directory links even after the store has been opened', t => {
  const cwd = workspace(t);
  const outside = workspace(t);
  const store = new RunStore(cwd, 'saved');
  store.save({ id: store.id, status: 'paused' });
  const root = join(cwd, '.soft-landing');
  rmSync(root, { recursive: true });
  symlinkSync(outside, root, process.platform === 'win32' ? 'junction' : 'dir');
  for (const operation of [() => listRuns(cwd), () => store.load(), () => store.save({}), () => store.event('test', {}), () => acquireLock(cwd)]) {
    assert.throws(operation, /local directory/);
  }
  assert.deepEqual(readdirSync(outside), []);
});

test('new run files and controller directories are private on POSIX', { skip: process.platform === 'win32' }, t => {
  const cwd = workspace(t);
  const store = new RunStore(cwd);
  const state = { cwd };
  const lock = acquireLock(cwd);
  store.checkpoint(cp, state);
  store.event('sentinel', {});
  const root = join(cwd, '.soft-landing');
  for (const path of [root, join(root, 'controller.lock'), store.dir, ...readdirSync(store.dir).map(name => join(store.dir, name))]) {
    assert.equal(statSync(path).mode & 0o077, 0, path);
  }
  lock.release();
});

test('brief file sharing conflicts retry the same rename without removing the last good state', t => {
  const cwd = workspace(t);
  const file = join(cwd, 'state.json');
  atomicJson(file, { version: 1 });
  const replace = fs.renameSync;
  const failures = ['EPERM', 'EBUSY', 'EACCES'];
  let blocked, source;
  const renames = t.mock.method(fs, 'renameSync', (from, to) => {
    assert.equal(to, file);
    source ??= from;
    assert.equal(from, source);
    assert.equal(JSON.parse(readFileSync(file, 'utf8')).version, blocked ? 2 : 1);
    const code = blocked || failures.shift();
    if (code) throw Object.assign(new Error('rename failed'), { code });
    replace(from, to);
  });
  syncBuiltinESMExports();
  try {
    atomicJson(file, { version: 2 });
    assert.equal(renames.mock.callCount(), 4);
    for (const code of ['EPERM', 'ENOSPC']) {
      blocked = code;
      source = undefined;
      const before = renames.mock.callCount();
      assert.throws(() => atomicJson(file, { version: 3 }), { code });
      assert.equal(renames.mock.callCount() - before, code === 'EPERM' ? 6 : 1);
      assert.equal(JSON.parse(readFileSync(file, 'utf8')).version, 2);
      assert.deepEqual(readdirSync(cwd), ['state.json']);
    }
  } finally { renames.mock.restore(); syncBuiltinESMExports(); }
});

test('atomic state survives reopen, immutable checkpoints and file change inspection', () => {
  const cwd = mkdtempSync(join(tmpdir(), 'landing-store-'));
  try {
    writeFileSync(join(cwd, 'file.txt'), 'one');
    const store = new RunStore(cwd); const state = { cwd };
    store.checkpoint(cp, state); const first = state.checkpointFile;
    const before = new RunStore(cwd, store.id).load().checkpoint.actualState;
    writeFileSync(join(cwd, 'file.txt'), 'two');
    assert.notEqual(snapshot(cwd, cp.files).files['file.txt'].sha256, before.files['file.txt'].sha256);
    store.checkpoint({ ...cp, nextStep: 'three' }, state);
    assert.ok(existsSync(join(store.dir, first))); assert.notEqual(state.checkpointFile, first);
    store.event('uncertain', { id: 'tool-1' }); assert.match(readFileSync(join(store.dir, 'events.jsonl'), 'utf8'), /tool-1/);
  } finally { rmSync(cwd, { recursive: true, force: true }); }
});
test('workspace lock refuses concurrent owners and unlocking live PID', () => {
  const cwd = mkdtempSync(join(tmpdir(), 'landing-lock-'));
  try { const lock = acquireLock(cwd); assert.throws(() => acquireLock(cwd), /locked/); assert.throws(() => unlock(cwd), /alive/); lock.release(); const next = acquireLock(cwd); next.release(); }
  finally { rmSync(cwd, { recursive: true, force: true }); }
});
test('stale lock can be explicitly removed; run path traversal refused', () => {
  const cwd = mkdtempSync(join(tmpdir(), 'landing-lock-'));
  try { atomicJson(join(cwd, '.soft-landing/controller.lock'), { pid: null, childPid: null }); unlock(cwd); assert.throws(() => new RunStore(cwd, '../oops')); }
  finally { rmSync(cwd, { recursive: true, force: true }); }
});
test('checkpoints do not read outside paths', () => {
  assert.equal(snapshot(process.cwd(), ['../outside.txt']).files['../outside.txt'], 'outside workspace; inspect manually');
});

test('a file rewritten during review is never reported as unchanged', t => {
  const cwd = workspace(t);
  const files = ['draft.txt'];
  const file = join(fs.realpathSync.native(cwd), files[0]);
  writeFileSync(file, 'first draft');
  const actualState = snapshot(cwd, files, { includeGit: false });
  const read = fs.readFileSync;
  const observer = t.mock.method(fs, 'readFileSync', (path, ...args) => {
    const bytes = read(path, ...args);
    if (path === file) writeFileSync(file, 'ready for review');
    return bytes;
  });
  syncBuiltinESMExports();
  try {
    assert.deepEqual(compareCheckpointFiles(cwd, { files, actualState }), ['unchecked "draft.txt" (changed during inspection)']);
  } finally { observer.mock.restore(); syncBuiltinESMExports(); }
  assert.deepEqual(compareCheckpointFiles(cwd, { files, actualState }), ['changed "draft.txt"']);
});

test('checking a missing receipt cannot combine the old observation with a new link destination', t => {
  const cwd = fs.realpathSync.native(workspace(t));
  const folder = join(cwd, 'current');
  const files = ['current/review.json'];
  mkdirSync(folder);
  mkdirSync(join(cwd, 'previous'));
  writeFileSync(join(cwd, 'previous/review.json'), 'R-158');
  const lstat = fs.lstatSync;
  let swapped = false;
  const observer = t.mock.method(fs, 'lstatSync', (path, ...args) => {
    const info = lstat(path, ...args);
    if (!info && path === join(folder, 'review.json') && !swapped) {
      swapped = true;
      fs.rmdirSync(folder);
      symlinkSync(join(cwd, 'previous'), folder, process.platform === 'win32' ? 'junction' : 'dir');
    }
    return info;
  });
  let actualState;
  syncBuiltinESMExports();
  try { actualState = snapshot(cwd, files, { includeGit: false }); }
  finally { observer.mock.restore(); syncBuiltinESMExports(); }
  assert.equal(swapped, true);
  assert.match(compareCheckpointFiles(cwd, { files, actualState })[0], /^unchecked /);
});

test('portable comparisons detect executable and link target changes with identical bytes', { skip: process.platform === 'win32' }, t => {
  const cwd = workspace(t);
  const files = ['build.sh', 'current'];
  for (const name of ['build.sh', 'private-a', 'private-b']) writeFileSync(join(cwd, name), 'same');
  fs.chmodSync(join(cwd, 'build.sh'), 0o755);
  symlinkSync('private-a', join(cwd, 'current'));
  const { id } = savePortable(bindProject(cwd), { ...cp, files });
  const store = new RunStore(cwd, id);
  const { checkpoint } = store.load();
  assert.doesNotMatch(readFileSync(join(store.dir, 'state.json'), 'utf8'), /private-a/);
  const unchanged = ['unchanged "build.sh"', 'unchanged "current"'];
  assert.deepEqual(compareCheckpointFiles(cwd, checkpoint), unchanged);

  fs.chmodSync(join(cwd, 'build.sh'), 0o644);
  rmSync(join(cwd, 'current'));
  symlinkSync('private-b', join(cwd, 'current'));
  assert.deepEqual(compareCheckpointFiles(cwd, checkpoint), [
    'changed "build.sh" (execute permissions changed)', 'changed "current" (resolved path changed)',
  ]);
  writeFileSync(join(cwd, 'build.sh'), 'revised');
  assert.equal(compareCheckpointFiles(cwd, checkpoint)[0],
    'changed "build.sh" (contents changed, execute permissions changed)');
  writeFileSync(join(cwd, 'build.sh'), 'same');
  checkpoint.actualState.files['build.sh'].executeBits = '73';
  checkpoint.actualState.files.current.targetHash = null;
  assert.deepEqual(compareCheckpointFiles(cwd, checkpoint), [
    'unchecked "build.sh" (invalid saved metadata)', 'unchecked "current" (invalid saved metadata)',
  ]);
  for (const file of files) {
    const { sha256, bytes } = checkpoint.actualState.files[file];
    checkpoint.actualState.files[file] = { sha256, bytes };
  }
  assert.deepEqual(compareCheckpointFiles(cwd, checkpoint), unchanged);
});

test('checkpoint paths follow POSIX symlinks before evaluating parent segments', { skip: process.platform === 'win32' }, t => {
  const cwd = workspace(t), outside = workspace(t);
  mkdirSync(join(cwd, 'src', 'bin'), { recursive: true });
  mkdirSync(join(outside, 'bin'));
  writeFileSync(join(cwd, 'draft'), 'unrelated');
  writeFileSync(join(cwd, 'src', 'draft'), 'original');
  writeFileSync(join(outside, 'draft'), 'external');
  symlinkSync('src/bin', join(cwd, 'bin'));
  symlinkSync('bin/../draft', join(cwd, 'link'));
  symlinkSync(join(outside, 'bin'), join(cwd, 'external'));
  symlinkSync('external/../draft', join(cwd, 'outside-link'));
  const files = ['bin/../draft', 'link', 'outside-link', 'draft/'];
  const actualState = snapshot(cwd, files);
  assert.equal(actualState.files['outside-link'], 'symlink outside workspace; inspect manually');
  assert.equal(actualState.files['draft/'], 'unreadable');
  writeFileSync(join(cwd, 'src', 'draft'), 'revised');
  assert.deepEqual(compareCheckpointFiles(cwd, { files, actualState }), [
    'changed "bin/../draft"', 'changed "link"',
    'unchecked "outside-link" (no saved fingerprint)', 'unchecked "draft/" (no saved fingerprint)',
  ]);
});

test('workspace aliases preserve file hashes while links escaping the workspace remain excluded', () => {
  const root = mkdtempSync(join(tmpdir(), 'landing-alias-'));
  try {
    const workspace = join(root, 'workspace'), outside = join(root, 'outside'), alias = join(root, 'alias');
    mkdirSync(workspace); mkdirSync(outside);
    writeFileSync(join(workspace, 'inside.txt'), 'inside');
    writeFileSync(join(outside, 'private.txt'), 'outside');
    const type = process.platform === 'win32' ? 'junction' : 'dir';
    symlinkSync(workspace, alias, type);
    symlinkSync(outside, join(workspace, 'external'), type);
    const files = ['inside.txt', 'external/private.txt', '__proto__', '..config'];
    writeFileSync(join(workspace, '__proto__'), 'ordinary filename');
    writeFileSync(join(workspace, '..config'), 'local configuration');
    const result = snapshot(alias, files);
    assert.match(result.files['inside.txt'].sha256, /^[a-f0-9]{64}$/);
    assert.equal(result.files['external/private.txt'], 'symlink outside workspace; inspect manually');
    const saved = JSON.parse(JSON.stringify({ files, actualState: result }));
    assert.deepEqual(compareCheckpointFiles(alias, saved), [
      'unchanged "inside.txt"', 'unchecked "external/private.txt" (no saved fingerprint)',
      'unchanged "__proto__"', 'unchanged "..config"',
    ]);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
