import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

test('demo compares real temporary files without using the current project, account, network or subprocesses', t => {
  const root = mkdtempSync(join(tmpdir(), 'soft landing trial '));
  t.after(() => rmSync(root, { force: true, recursive: true }));
  const cwd = join(root, 'private');
  mkdirSync(cwd);
  for (const file of ['draft.md', 'outline.md', 'receipt.json', '.soft-landing']) {
    writeFileSync(join(cwd, file), 'Private');
  }
  const guard = join(root, 'guard.cjs');
  writeFileSync(guard, [
    "const child = require('node:child_process');",
    "const refuse = () => process.exit(77);",
    "child.spawn = child.spawnSync = child.execFileSync = child.execSync = refuse;",
    "globalThis.fetch = require('node:net').Socket.prototype.connect = refuse;",
    "require('node:module').syncBuiltinESMExports();",
  ].join('\n'));
  const cli = fileURLToPath(new URL('../src/cli.js', import.meta.url));
  const run = (...args) => spawnSync(process.execPath, ['--require', guard, cli, 'demo', ...args], {
    cwd, encoding: 'utf8', windowsHide: true, timeout: 10000,
    env: { HOME: root, USERPROFILE: root, TMPDIR: root, TEMP: root, TMP: root, SystemRoot: process.env.SystemRoot || '' },
  });
  const result = run();
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stderr, '');
  assert.match(result.stdout, /^Soft Landing · Offline simulation · No account data used/);
  assert.match(result.stdout, /Simulated warning · 15% of 5h quota left · Agent saved progress\nSimulated pause · 5% of 5h quota left/);
  assert.match(result.stdout, /Changed +draft\.md\nMissing +outline\.md\nCreated +receipt\.json/);
  assert.match(result.stdout, /Uncertain +Review request[\s\S]*Next +Verify before retrying[\s\S]*#42 · Review queued[\s\S]*v2\.3.*v2\.4/);
  assert.match(result.stdout, /Don't resend\. That risks a duplicate\.\nCheck whether to update #42 for v2\.4\.\nFind out why outline\.md is missing\./);
  assert.doesNotMatch(result.stdout, /private|portable-|\.soft-landing|\x1b/i);
  assert.equal(run('--cwd', cwd).status, 1);
  assert.deepEqual(readdirSync(root).sort(), ['guard.cjs', 'private']);
  assert.equal(readdirSync(cwd).length, 4);
  for (const file of readdirSync(cwd)) assert.equal(readFileSync(join(cwd, file), 'utf8'), 'Private');
});

test('the documented offline demo walks through pause, read-only views, and verified resume', t => {
  const temp = mkdtempSync(join(tmpdir(), 'soft-landing-demo-test-'));
  t.after(() => rmSync(temp, { recursive: true, force: true }));
  const root = fileURLToPath(new URL('../', import.meta.url));
  const result = spawnSync(process.execPath, ['scripts/offline-demo.js'], {
    cwd: root,
    encoding: 'utf8',
    env: { ...process.env, TMPDIR: temp, TMP: temp, TEMP: temp, CODEX_BIN: join(temp, 'must-not-use') },
    timeout: 20000,
    windowsHide: true,
  });
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stderr, '');

  let remaining = result.stdout;
  for (const expected of [
    'simulated 5h quota',
    'No account or model.',
    'Start a task: draft a release note.',
    '15% remaining: budget warning accepted.',
    '5% remaining. Pause requested and progress saved.',
    'Read the saved notes (status --summary)',
    'Status: paused',
    'Saved the release-note draft and outline.',
    'Tests:',
    'Draft heading check passed',
    'Saved next step: Inspect changed or missing files and check the local review receipt before retrying.',
    'Unknown actions:',
    'outcome-unknown): record sample review receipt',
    'Safe next step: Verify the workspace and check any uncertain outcomes before continuing.',
    'Compare files with the save (status --files)',
    'changed "draft.md"',
    'missing "outline.md"',
    'unchecked "attachments" (no saved fingerprint)',
    'The task resumed and saved progress. The draft edit stayed intact and the review ran once.',
  ]) {
    const index = remaining.indexOf(expected);
    assert.ok(index >= 0, `Missing or out of order: ${expected}\n${result.stdout}`);
    remaining = remaining.slice(index + expected.length);
  }
  assert.deepEqual(readdirSync(temp), [], 'The demo cleans up its own workspace');
});
