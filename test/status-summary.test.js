import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { RunStore } from '../src/store.js';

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
    require('node:module').syncBuiltinESMExports();
  `);
  const status = (...args) => spawnSync(process.execPath,
    ['--require', guard, cli, 'status', '--cwd', cwd, ...args], {
      cwd, encoding: 'utf8', windowsHide: true, timeout: 10000,
      env: { ...process.env, CODEX_BIN: process.execPath },
    });
  const contents = () => Object.fromEntries(readdirSync(cwd, { recursive: true, withFileTypes: true }).map(entry => {
    const path = join(entry.parentPath, entry.name);
    return [relative(cwd, path), entry.isDirectory() ? null : readFileSync(path)];
  }));
  return { cwd, status, contents };
}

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
