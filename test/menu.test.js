import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { RunStore } from '../src/store.js';

const menu = fileURLToPath(new URL('../src/menu.js', import.meta.url));
const resumePrompt = 'Resume this task now? (y/N): ';

async function selectRun(t, prepare, canResume) {
  const root = mkdtempSync(join(tmpdir(), 'soft-landing-menu-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const cwd = join(realpathSync(root), "Editor's $ draft");
  mkdirSync(cwd);
  prepare(cwd);
  const contents = () => readdirSync(cwd, { recursive: true, withFileTypes: true }).map(entry => {
    const path = join(entry.parentPath, entry.name);
    return [path, entry.isFile() ? readFileSync(path) : null];
  }).sort(([a], [b]) => a.localeCompare(b));
  const before = contents();
  const guard = join(root, 'guard.cjs');
  writeFileSync(guard, `
    const fs = require('node:fs');
    const child = require('node:child_process');
    child.spawn = child.spawnSync = () => {
      fs.writeFileSync('unexpected-spawn', 'launch attempted');
      throw new Error('Viewing a saved task must run offline');
    };
    require('node:module').syncBuiltinESMExports();
  `);
  const env = {
    CODEX_BIN: join(root, 'no-codex'), CODEX_HOME: root, HOME: root, USERPROFILE: root,
    SystemRoot: process.env.SystemRoot || '',
  };
  const child = spawn(process.execPath, ['--require', guard, menu], { cwd, env, timeout: 10000, windowsHide: true });
  const steps = [
    ['Choose: ', '4'],
    ['Project folder (paste its full path): ', cwd],
    ['Task number (0 = back): ', '1'],
    ...(canResume ? [[resumePrompt, 'n']] : []),
    ['Choose: ', '0'],
  ];
  let stdout = '', stderr = '', offset = 0;
  child.stdout.setEncoding('utf8').on('data', chunk => {
    stdout += chunk;
    const [prompt, answer] = steps[0] || [];
    if (!prompt) return;
    const position = stdout.indexOf(prompt, offset);
    if (position === -1) return;
    offset = position + prompt.length;
    steps.shift();
    child.stdin.write(answer + '\n');
  });
  child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk; });
  const [code, signal] = await once(child, 'close');
  assert.equal(code, 0, `${signal || stderr}\n${stdout}`);
  assert.deepEqual(steps, []);
  assert.deepEqual(contents(), before, 'Viewing a run must leave the workspace and saved state unchanged');
  return { stdout, stderr };
}

test('Desktop menu displays the checkpoint summary and file preview before asking to resume', async t => {
  const { stdout, stderr } = await selectRun(t, cwd => {
    const store = new RunStore(cwd, 'paused-draft');
    const state = {
      id: store.id, cwd, status: 'paused', goal: 'Review the draft', lastTurnCheckpointSaved: true,
      tools: { review: { type: 'commandExecution', status: 'outcome-unknown', command: 'record review receipt' } },
    };
    writeFileSync(join(cwd, 'draft.md'), 'original draft');
    writeFileSync(join(cwd, 'outline.md'), 'outline');
    mkdirSync(join(cwd, 'attachments'));
    store.checkpoint({
      source: 'agent',
      completed: ['Saved the draft'],
      files: ['draft.md', 'outline.md', 'attachments'],
      tests: ['Heading check passed'],
      nextStep: 'Check the review receipt before repeating the action.',
    }, state);
    writeFileSync(join(cwd, 'draft.md'), 'edited draft');
    rmSync(join(cwd, 'outline.md'));
  }, true);

  assert.equal(stderr, '');
  const [beforeResume] = stdout.split(resumePrompt);
  let remaining = beforeResume;
  for (const expected of [
    '1  Paused | Review the draft',
    'Run: paused-draft',
    'Status: paused',
    'Completed in checkpoint:\n  - Saved the draft',
    'Tests recorded in checkpoint:\n  - Heading check passed',
    'Unknown actions:\n  - review (commandExecution, outcome-unknown): record review receipt',
    'Safe next step: Verify the workspace and check any uncertain outcomes before continuing.',
    'Checkpoint next step: Check the review receipt before repeating the action.',
    'Checkpoint files',
    'changed "draft.md"',
    'missing "outline.md"',
    'unchecked "attachments" (no saved fingerprint)',
  ]) {
    const index = remaining.indexOf(expected);
    assert.ok(index >= 0, `Missing or out of order: ${expected}\n${beforeResume}`);
    remaining = remaining.slice(index + expected.length);
  }
  assert.doesNotMatch(beforeResume, /"id": "paused-draft"/);
});

test('Desktop menu explains when no checkpoint was saved', async t => {
  const { stdout, stderr } = await selectRun(t, cwd => {
    const store = new RunStore(cwd, 'no-checkpoint');
    store.save({ id: store.id, cwd, status: 'paused', lastTurnCheckpointSaved: false });
  }, true);
  assert.equal(stderr, '');
  const [beforeResume] = stdout.split(resumePrompt);
  assert.match(beforeResume, /No valid agent checkpoint has been saved yet/);
  assert.match(beforeResume, /Checkpoint files\nFile list not recorded\./);
});

for (const [scenario, error] of [
  ['missing', /Notice: No saved state for run missing/],
  ['malformed', /Notice: .*JSON/],
]) {
  test(`Desktop menu reports a ${scenario} state file and returns to the menu`, async t => {
    const { stdout, stderr } = await selectRun(t, cwd => {
      const store = new RunStore(cwd, scenario);
      mkdirSync(store.dir, { recursive: true });
      if (scenario === 'malformed') writeFileSync(join(store.dir, 'state.json'), 'invalid JSON');
    }, false);
    assert.match(stdout, /Cannot read saved state/);
    assert.match(stderr, error);
    assert.ok(!stdout.includes('Checkpoint files') && !stdout.includes(resumePrompt));
  });
}
