import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, readlinkSync, rmSync, symlinkSync, truncateSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { RunStore } from '#app/store.js';
import { validateConfig } from '#app/config.js';
import { LimitMonitor } from '#app/limits.js';

const cli = fileURLToPath(new URL('../src/cli.js', import.meta.url));

function workspace(t) {
  const cwd = mkdtempSync(join(tmpdir(), 'landing-summary-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  // Trap the launch itself, even if the CLI would immediately kill the app-server.
  const guard = join(cwd, 'no-child-process.cjs');
  writeFileSync(guard, `
    const childProcess = require('node:child_process');
    childProcess.spawn = childProcess.spawnSync = () => {
      require('node:fs').writeFileSync('unexpected-child-process', 'launch attempted');
      throw new Error('Status must run offline');
    };
    const fs = require('node:fs');
    const { basename } = require('node:path');
    const readFileSync = fs.readFileSync;
    fs.readFileSync = (path, ...options) => {
      if (typeof path === 'string' && basename(path) === 'private') {
        fs.writeFileSync('unexpected-external-read', 'read attempted');
        throw new Error('Status must leave external files unread');
      }
      if (typeof path === 'string' && basename(path) === 'unreadable') {
        throw Object.assign(new Error('Permission denied'), { code: 'EACCES' });
      }
      return readFileSync(path, ...options);
    };
    require('node:module').syncBuiltinESMExports();
  `);
  const status = (...args) => spawnSync(process.execPath,
    ['--require', guard, cli, 'status', '--cwd', cwd, ...args], {
      cwd, encoding: 'utf8', windowsHide: true, timeout: 10000,
      env: { ...process.env, CODEX_BIN: process.execPath },
    });
  const contents = () => Object.fromEntries(readdirSync(cwd, { recursive: true, withFileTypes: true }).map(entry => {
    const path = join(entry.parentPath, entry.name);
    if (entry.isSymbolicLink()) return [relative(cwd, path), readlinkSync(path)];
    return [relative(cwd, path), entry.isDirectory() ? null : readFileSync(path)];
  }));
  return { cwd, status, contents };
}

test('status --list shows saved activity without task text, even when captured by an agent', t => {
  const { cwd, status, contents } = workspace(t);
  const empty = contents();
  const first = status('--list');
  assert.equal(first.status, 0, first.stderr);
  assert.match(first.stdout, /No Soft Landing tasks/);
  assert.deepEqual(contents(), empty);

  new RunStore(cwd, 'managed').save({
    createdAt: '2026-01-01', updatedAt: '2026-01-03T02:00:00+02:00', status: 'paused',
    goal: 'private goal', threadId: 'private thread', error: 'private error',
    priorGuidance: 'private earlier', pendingResumePrompt: 'private pending', unconfirmedResumePrompt: 'private uncertain',
    checkpoint: { goal: 'private revision', nextStep: 'private plan', files: ['private file'] },
    tools: { build: { command: 'private command' } }, warnings: [{ error: 'private warning' }],
  });
  new RunStore(cwd, 'portable-notes').save({
    cwd, kind: 'portable', status: 'saved', goal: 'private notes',
    checkpoint: { source: 'portable', at: '2026-01-02T00:00:00.000Z', goal: 'private notes', nextStep: 'Check it', files: [] },
  });
  new RunStore(cwd, 'legacy').save({ status: 'private status', createdAt: 'Thu, 01 Jan 2026 00:00:00 GMT (private date)' });
  mkdirSync(join(cwd, '.soft-landing', 'runs', 'private folder'));
  const before = contents();
  const list = status('--list');
  assert.equal(list.status, 0, list.stderr);
  assert.equal(list.stderr, '');
  assert.deepEqual(list.stdout.trimEnd().split(/\r?\n/), [
    'managed  2026-01-03T00:00:00.000Z  Paused',
    'portable-notes  2026-01-02T00:00:00.000Z  Portable',
    'legacy  2026-01-01T00:00:00.000Z  Check saved task',
    '[invalid run ID]  No date  Cannot read saved state',
  ]);
  assert.deepEqual(contents(), before);
});

test('CLI summarizes the last valid checkpoint and unknown actions without changing the saved run', t => {
  const { cwd, status, contents } = workspace(t);
  const store = new RunStore(cwd, 'paused-run');
  const state = {
    id: store.id, cwd, status: 'paused', goal: 'Prepare notes', threadId: 'thread',
    lastTurnCheckpointSaved: false,
    tools: {
      lint: { type: 'commandExecution', command: 'npm run lint', status: 'completed' },
      publish: { type: 'commandExecution', command: 'publish notes', status: 'outcome-unknown' },
    },
  };
  store.checkpoint({
    source: 'agent', goal: state.goal, completed: ['Draft saved'], files: [],
    tests: ['node --test test/notes.test.js — 3 passed'], open: ['Review footnotes'],
    uncertain: ['Delivery receipt unavailable'], nextStep: 'Read the draft and check the receipt.',
  }, state);
  store.event('item/started', { id: 'publish', type: 'commandExecution', command: 'publish notes' });
  const before = contents();

  const summary = status('--run', store.id, '--summary');
  assert.equal(summary.status, 0, summary.stderr);
  assert.ok(summary.stdout.includes(state.checkpointFile));
  for (const expected of [
    'Status: paused', 'Showing the previous checkpoint.', 'Draft saved',
    'Tests recorded in checkpoint:', 'node --test test/notes.test.js — 3 passed',
    'Review footnotes', 'Delivery receipt unavailable', 'publish notes', 'outcome-unknown',
    'Verify', 'Checkpoint next step: Read the draft and check the receipt.',
  ]) assert.ok(summary.stdout.includes(expected), summary.stdout);
  assert.doesNotMatch(summary.stdout, /npm run lint/);
  assert.ok(summary.stdout.indexOf('Checkpoint next step:') < summary.stdout.indexOf('Unknown actions:'));
  assert.match(summary.stdout.trimEnd(), /Safe next step: Verify .*before continuing\.$/);

  const normal = status('--run', store.id);
  assert.equal(normal.status, 0, normal.stderr);
  assert.deepEqual(JSON.parse(normal.stdout), {
    id: store.id, status: 'paused', goal: state.goal, threadId: state.threadId,
    checkpoint: state.checkpointFile, nextStep: state.checkpoint.nextStep,
    checkpointWarning: 'No new valid checkpoint was saved for the last turn. Showing the previous checkpoint.',
    tools: state.tools,
  });
  assert.deepEqual(contents(), before);
});

test('CLI labels missing legacy summary fields and keeps the saved next step', t => {
  const { cwd, status, contents } = workspace(t);
  const store = new RunStore(cwd, 'legacy');
  const state = { id: store.id, cwd };
  store.checkpoint({ goal: 'Legacy goal', files: [], nextStep: 'Verify the draft.' }, state);
  const before = contents();

  const summary = status('--run', store.id, '--summary');
  assert.equal(summary.status, 0, summary.stderr);
  assert.ok(summary.stdout.includes(state.checkpointFile));
  for (const expected of [
    'Status: Not recorded', 'Last turn checkpoint status: Not recorded',
    'Tests recorded in checkpoint: Not recorded', 'Unknown actions: Not recorded',
    'Checkpoint next step: Verify the draft.',
  ]) assert.ok(summary.stdout.includes(expected), summary.stdout);
  assert.deepEqual(contents(), before);
});

test('CLI summary distinguishes an initial checkpoint from confirmed progress', t => {
  const { cwd, status, contents } = workspace(t);
  const store = new RunStore(cwd, 'initial');
  const state = { id: store.id, cwd, status: 'paused', lastTurnCheckpointSaved: false, tools: {} };
  store.checkpoint({
    source: 'controller-initial', goal: 'Draft notes', completed: [], files: [],
    tests: [], open: ['Draft notes'], uncertain: [], nextStep: 'Inspect the workspace.',
  }, state);
  const before = contents();

  const summary = status('--run', store.id, '--summary');
  assert.equal(summary.status, 0, summary.stderr);
  for (const expected of [
    `Checkpoint: ${state.checkpointFile} (controller initial)`,
    'No valid agent checkpoint has been saved yet.',
    'Completed in checkpoint: None recorded',
    'Tests recorded in checkpoint: Not recorded', 'Unknown actions: None recorded',
  ]) assert.ok(summary.stdout.includes(expected), summary.stdout);
  assert.deepEqual(contents(), before);
});

test('an in-progress status is a saved observation and prompts manual checks before unlocking', t => {
  const { cwd, status, contents } = workspace(t);
  const store = new RunStore(cwd, 'interrupted');
  store.save({ id: store.id, cwd, status: 'running', threadId: 'old-thread' });
  const before = contents();
  const summary = status('--run', store.id, '--summary');
  assert.equal(summary.status, 0, summary.stderr);
  assert.match(summary.stdout, /in progress at its last save.*controller and app-server.*before unlocking or resuming/);
  assert.deepEqual(contents(), before);
});

test('CLI summary requires a valid saved run without creating state', t => {
  const { status, contents } = workspace(t);
  const before = contents();
  for (const [args, error] of [
    [[], /status --summary requires --run ID/],
    [['--run', '../invalid'], /Invalid run ID/],
    [['--run', 'missing'], /No saved state for run missing/],
  ]) {
    const result = status('--summary', ...args);
    assert.equal(result.status, 1, result.stderr);
    assert.match(result.stderr, error);
  }
  assert.deepEqual(contents(), before);
});

test('CLI previews only checkpoint files without changing the workspace or spawning a process', t => {
  const { cwd, status, contents } = workspace(t);
  const outside = mkdtempSync(join(tmpdir(), 'landing-preview-outside-'));
  t.after(() => rmSync(outside, { recursive: true, force: true }));
  mkdirSync(join(cwd, 'linked'));
  mkdirSync(join(cwd, '.git'));
  writeFileSync(join(cwd, '.git/index'), 'index bytes');
  for (const file of ['same', 'changed', 'removed', 'legacy', 'large', 'unreadable', 'linked/private', 'linked/dangling']) {
    writeFileSync(join(cwd, file), 'original contents');
  }
  const store = new RunStore(cwd, 'preview');
  const state = { id: store.id, cwd, status: 'paused' };
  store.checkpoint({ files: ['same', 'changed', 'removed', 'legacy', 'large', 'unreadable', 'linked/private', 'linked/dangling'] }, state);
  delete state.checkpoint.actualState.files.legacy;
  store.save(state);
  writeFileSync(join(cwd, 'changed'), 'modified content'); // Same byte count, different hash.
  rmSync(join(cwd, 'removed'));
  truncateSync(join(cwd, 'large'), 5 * 1024 * 1024 + 1);
  rmSync(join(cwd, 'linked'), { recursive: true });
  symlinkSync(outside, join(cwd, 'linked'), process.platform === 'win32' ? 'junction' : 'dir');
  writeFileSync(join(outside, 'private'), 'original contents');
  writeFileSync(join(cwd, 'unlisted'), 'unlisted contents');
  const before = contents();

  const preview = status('--run', store.id, '--files');
  assert.equal(preview.status, 0, preview.stderr);
  assert.ok(preview.stdout.includes(state.checkpointFile));
  for (const expected of [
    'unchanged "same"', 'changed "changed"', 'missing "removed"',
    'unchecked "legacy"', 'unchecked "large"', 'unchecked "unreadable" (unreadable)',
    'unchecked "linked/private"', 'unchecked "linked/dangling"',
  ]) {
    assert.ok(preview.stdout.split('\n').some(line =>
      line === expected || line.startsWith(expected + ' (')), preview.stdout);
  }
  assert.doesNotMatch(preview.stdout, /original contents|modified content|unlisted/);
  assert.deepEqual(contents(), before);
});

test('CLI file preview handles legacy checkpoints, the file limit and invalid requests', t => {
  const { cwd, status, contents } = workspace(t);
  const before = contents();
  for (const [args, error] of [
    [[], /status --files requires --run ID/],
    [['--run', '../invalid'], /Invalid run ID/],
    [['--run', 'missing'], /No saved state for run missing/],
    [['--run', 'missing', '--summary'], /either --summary or --files/],
  ]) {
    const result = status('--files', ...args);
    assert.equal(result.status, 1, result.stderr);
    assert.match(result.stderr, error);
  }
  assert.deepEqual(contents(), before);

  const store = new RunStore(cwd, 'legacy-preview');
  store.save({ id: store.id, cwd, checkpoint: { files: ['legacy'] } });
  const legacy = status('--run', store.id, '--files');
  assert.equal(legacy.status, 0, legacy.stderr);
  assert.match(legacy.stdout, /unchecked "legacy".*no saved fingerprint/);

  writeFileSync(join(cwd, 'past-limit'), 'saved value');
  const files = [...Array.from({ length: 200 }, (_, index) => `entry-${index}`), 'past-limit'];
  const state = { id: store.id, cwd };
  store.checkpoint({ files }, state);
  // A saved hash beyond the bound must not cause an extra file to be read.
  state.checkpoint.actualState.files['past-limit'] = { sha256: '0'.repeat(64), bytes: 11 };
  store.save(state);
  const saved = contents();
  const limited = status('--run', store.id, '--files');
  assert.equal(limited.status, 0, limited.stderr);
  assert.match(limited.stdout, /unchecked "past-limit".*200-file limit/);
  assert.deepEqual(contents(), saved);
});

test('CLI summary keeps missing and stale quota observations offline for profiled runs', t => {
  const { cwd, status, contents } = workspace(t);
  const store = new RunStore(cwd, 'profiled');
  const config = validateConfig({ weekdayThresholds: { timeZone: 'Europe/Berlin', days: {
    mon: { warningRemaining: 30, handoffRemaining: 15 },
  } } });
  const observedAt = Date.parse('2026-12-28T22:55:00Z');
  const evaluatedAt = observedAt + 181000;
  const monitor = new LimitMonitor(config);
  monitor.ingest({ rateLimits: {
    primary: { usedPercent: 40, windowDurationMins: 300, resetsAt: observedAt / 1000 + 3600 },
  } }, observedAt, true);
  const { actions, ...stale } = monitor.evaluate(evaluatedAt);
  const at = new Date(evaluatedAt).toISOString();

  for (const [limits, expected] of [
    [undefined, ['Saved quota evaluation (offline): Not recorded']],
    [{ at, health: 'fresh', windows: [{ key: 'codex/primary', windowDurationMins: 300, remaining: 60 }] },
      [at, '5h thresholds: Not recorded', '5h remaining: codex/primary: 60%']],
    [{ at }, ['data at evaluation: Not recorded', '5h thresholds: Not recorded', '5h remaining: Not recorded']],
    [{ at, ...stale }, [
      'Saved quota evaluation (offline): 2026-12-28T22:58:01.000Z | data at evaluation: unknown',
      '5h thresholds (mon, Europe/Berlin, weekday profile) | warn at 30% | handoff at 15%',
      '5h remaining: No usable reading in saved evaluation',
    ]],
  ]) {
    store.save({ cwd, id: store.id, status: 'paused', config, limits });
    const before = contents();
    const summary = status('--run', store.id, '--summary');
    assert.equal(summary.status, 0, summary.stderr);
    for (const line of expected) assert.ok(summary.stdout.includes(line), summary.stdout);
    const normal = status('--run', store.id);
    assert.equal(normal.status, 0, normal.stderr);
    assert.deepEqual(JSON.parse(normal.stdout), { id: store.id, status: 'paused' });
    assert.deepEqual(contents(), before);
  }
});

test('a beta 1 quota block uses its saved handoff only for the matching window', t => {
  const { cwd, status, contents } = workspace(t);
  const store = new RunStore(cwd, 'older');
  const short = { key: 'codex/primary', remaining: 14, windowDurationMins: 300, resetsAt: 9000 };
  const weekly = { key: 'codex/secondary', remaining: 65, windowDurationMins: 10080, resetsAt: 80000 };
  store.save({
    cwd, status: 'waiting-for-budget', config: { handoffRemaining: 15 },
    limits: { health: 'fresh', canStart: false, windows: [short, weekly] },
    pendingWarnings: [{ ...short, severity: 'handoff' }, { ...weekly, resetsAt: 70000, severity: 'handoff' }],
  });
  const saved = contents();
  const summary = status('--run', store.id, '--summary');
  assert.equal(summary.status, 0, summary.stderr);
  assert.match(summary.stdout, /5-hour window: 14% remaining/);
  assert.doesNotMatch(summary.stdout, /Quota unknown|Weekly window/);
  assert.deepEqual(contents(), saved);
});

test('a repeated legacy hold uses the saved threshold and a later successful check is not a block', t => {
  const { cwd, status } = workspace(t);
  const store = new RunStore(cwd, 'older');
  for (const canStart of [false, true]) {
    store.save({
      cwd, status: 'waiting-for-budget', config: { handoffRemaining: 10 },
      limits: { health: 'fresh', canStart, windows: [
        { key: 'codex/primary', remaining: canStart ? 86 : 4, windowDurationMins: 300 },
        { key: 'codex/secondary', remaining: 65, windowDurationMins: 10080 },
      ] },
      pendingWarnings: [],
    });
    const summary = status('--run', store.id, '--summary');
    assert.equal(summary.status, 0, summary.stderr);
    assert.match(summary.stdout, canStart ? /saved quota check passed/ : /5-hour window: 4% remaining/);
    assert.doesNotMatch(summary.stdout, /Quota unknown|Weekly window/);
  }
});

test('a beta 1 save cannot carry a previous beta 2 checkpoint approval past a later command', t => {
  const { cwd, status, contents } = workspace(t);
  const store = new RunStore(cwd, 'older');
  store.save({
    cwd, status: 'turn-completed', monitor: { sent: {}, expected: {} },
    checkpoint: { at: '2026-12-20T08:30:00Z' }, lastTurnCheckpointSaved: true,
    updatedAt: '2026-12-20T08:31:00Z', toolActivitySinceCheckpoint: false,
    tools: { save: { status: 'completed', at: '2026-12-21T11:00:00Z' } },
  });
  const before = contents();
  const result = JSON.parse(status('--run', store.id).stdout);
  assert.match(result.checkpointWarning, /Tools ran after this checkpoint/);
  assert.equal(result.updatedAt, undefined);
  assert.equal(store.load().lastTurnCheckpointSaved, undefined);
  assert.deepEqual(contents(), before);
});

test('tool activity after an otherwise valid checkpoint is visible in both status views', t => {
  const { cwd, status } = workspace(t);
  const store = new RunStore(cwd);
  store.save({ cwd, status: 'paused', lastTurnCheckpointSaved: true, toolActivitySinceCheckpoint: true });
  const warning = JSON.parse(status('--run', store.id).stdout).checkpointWarning;
  assert.match(warning, /Tools ran after this checkpoint/);
  assert.ok(status('--run', store.id, '--summary').stdout.includes(warning));
});

test('blocked summaries explain missing or unusable data without revealing pool IDs or writing state', t => {
  const { cwd, status, contents } = workspace(t);
  const store = new RunStore(cwd, 'waiting');
  for (const [limits, reason] of [
    [undefined, 'unavailable'],
    [{ health: 'unknown', issues: ['private-pool/primary: stale'] }, 'primary window: stale'],
    [{ health: 'unknown', issues: ['private-pool/secondary: invalid'] }, 'secondary window: invalid'],
    [{ health: 'unknown', issues: ['private-pool/primary: reset needs fresh confirmation'] }, 'reset needs fresh confirmation'],
    [{ health: 'unknown', issues: ['private-pool/secondary: invalid (missing window)'] }, 'secondary window: invalid (missing window)'],
    [{ health: 'unknown', issues: ['private-pool: unrecognized reason'] }, 'unavailable'],
    [{ windows: [{ severity: 'handoff', remaining: -1 }] }, 'unavailable'],
  ]) {
    store.save({ cwd, id: store.id, status: 'waiting-for-budget', limits });
    const before = contents();
    const summary = status('--run', store.id, '--summary');
    assert.equal(summary.status, 0, summary.stderr);
    assert.match(summary.stdout, /Quota unknown/);
    assert.ok(summary.stdout.includes(reason), summary.stdout);
    assert.doesNotMatch(summary.stdout, /private-pool|% remaining/);
    assert.deepEqual(JSON.parse(status('--run', store.id).stdout), { id: store.id, status: 'waiting-for-budget' });
    assert.deepEqual(contents(), before);
  }
});
