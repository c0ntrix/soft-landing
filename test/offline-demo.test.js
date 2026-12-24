import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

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
    'No account or model.',
    'Start a task: draft a release note.',
    '20% remaining: budget warning accepted.',
    '10% remaining: orderly pause requested and checkpoint saved.',
    'Read the checkpoint summary (status --summary):',
    'Status: paused',
    'Saved the release-note draft and outline.',
    'Tests recorded in checkpoint:',
    'Draft heading check passed',
    'Unknown actions:',
    'outcome-unknown): record sample review receipt',
    'Safe next step: Verify the workspace and check any uncertain outcomes before continuing.',
    'Checkpoint next step: Inspect changed or missing files and check the local review receipt before retrying.',
    'Compare checkpoint files (status --files):',
    'changed "draft.md"',
    'missing "outline.md"',
    'unchecked "attachments" (no saved fingerprint)',
    'Resume completed and saved a new checkpoint. The draft edit stayed intact and the review was not repeated.',
  ]) {
    const index = remaining.indexOf(expected);
    assert.ok(index >= 0, `Missing or out of order: ${expected}\n${result.stdout}`);
    remaining = remaining.slice(index + expected.length);
  }
  assert.deepEqual(readdirSync(temp), [], 'The demo cleans up its own workspace');
});
