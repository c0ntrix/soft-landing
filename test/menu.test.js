import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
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
    SystemRoot: process.env.SystemRoot || '', NODE_OPTIONS: '--require=../guard.cjs',
  };
  const child = spawn(process.execPath, [menu], { cwd, env, timeout: 10000, windowsHide: true });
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
  return { stdout, stderr, env, cwd, before, contents };
}

function assertOutput(result, expected, invocation) {
  const details = JSON.stringify({
    invocation, status: result.status, signal: result.signal,
    error: result.error?.message, stdout: result.stdout, stderr: result.stderr,
  });
  assert.equal(result.error, undefined, details);
  assert.equal(result.signal, null, details);
  assert.equal(result.status, 0, details);
  assert.match(result.stdout, expected, details);
}

test('Desktop menu shows working summary and file preview commands before asking to resume', async t => {
  const { stdout, stderr, env, cwd, before, contents } = await selectRun(t, cwd => {
    const store = new RunStore(cwd, 'paused-draft');
    const state = { id: store.id, cwd, status: 'paused', goal: 'Review the draft', lastTurnCheckpointSaved: true };
    writeFileSync(join(cwd, 'draft.md'), 'original draft');
    store.checkpoint({
      source: 'agent', completed: ['Saved the draft'], files: ['draft.md'], tests: ['Heading check passed'],
    }, state);
    writeFileSync(join(cwd, 'draft.md'), 'edited draft');
  }, true);

  assert.equal(stderr, '');
  assert.match(stdout, /1  Paused \| Review the draft/);
  assert.match(stdout, /"id": "paused-draft"/);
  const [guidance] = stdout.split(resumePrompt);
  assert.match(guidance, /answer N and copy these read-only commands/);
  for (const [view, expected] of [['summary', /Heading check passed/], ['files', /changed "draft.md"/]]) {
    const command = guidance.split('\n').find(line => line.endsWith(' --' + view));
    assert.ok(command, guidance);
    const options = { cwd, env, encoding: 'utf8', timeout: 10000, windowsHide: true };
    const cli = fileURLToPath(new URL('../src/cli.js', import.meta.url));
    const argv = [cli, 'status', '--cwd', cwd, '--run', 'paused-draft', '--' + view];
    assertOutput(spawnSync(process.execPath, argv, options), expected, [process.execPath, ...argv]);

    const windows = process.platform === 'win32';
    const shell = windows ? join(env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe') : '/bin/sh';
    // Pass the printed command intact through the Windows process command line.
    const args = windows
      ? ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(command, 'utf16le').toString('base64')]
      : ['-c', command];
    assertOutput(spawnSync(shell, args, options), expected, [shell, command]);
  }
  assert.deepEqual(contents(), before, 'The printed commands must leave saved state unchanged');
});

test('Desktop menu still offers the views when no checkpoint was saved', async t => {
  const { stdout, stderr } = await selectRun(t, cwd => {
    const store = new RunStore(cwd, 'no-checkpoint');
    store.save({ id: store.id, cwd, status: 'paused', lastTurnCheckpointSaved: false });
  }, true);
  assert.equal(stderr, '');
  assert.match(stdout, /No valid agent checkpoint has been saved yet/);
  assert.match(stdout, /--summary[\s\S]*--files[\s\S]*Resume this task now/);
});

test('Desktop menu reports a missing state file and returns to the menu', async t => {
  const { stdout, stderr } = await selectRun(t, cwd => {
    mkdirSync(new RunStore(cwd, 'missing').dir, { recursive: true });
  }, false);
  assert.match(stdout, /Cannot read saved state/);
  assert.match(stderr, /Notice: No saved state for run missing/);
  assert.ok(!stdout.includes('--summary') && !stdout.includes(resumePrompt));
});
