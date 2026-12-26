import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const cli = fileURLToPath(new URL('../src/cli.js', import.meta.url));
const fixture = new URL('../test/fixtures/demo-server.js', import.meta.url);
const cwd = realpathSync.native(mkdtempSync(join(tmpdir(), 'soft-landing-demo-')));
const home = join(cwd, 'home');
const editedDraft = '# Release note with an editor’s change\n';

function run(command, ...args) {
  const result = spawnSync(process.execPath, [cli, command, '--cwd', cwd, ...args], {
    cwd,
    // The literal app-server argument becomes a Node script in this disposable workspace.
    env: { CODEX_BIN: command === 'status' ? join(cwd, 'no-server') : process.execPath,
      HOME: home, USERPROFILE: home, CODEX_HOME: home,
      SystemRoot: process.env.SystemRoot || '' },
    encoding: 'utf8',
    timeout: 10000,
    windowsHide: true,
  });
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr || result.stdout);
  return result;
}

function contents() {
  return readdirSync(cwd, { recursive: true, withFileTypes: true })
    .sort((a, b) => join(a.parentPath, a.name).localeCompare(join(b.parentPath, b.name)))
    .map(entry => {
      const path = join(entry.parentPath, entry.name);
      return [relative(cwd, path), entry.isFile() ? readFileSync(path) : entry.isDirectory()];
    });
}

try {
  console.log('Soft Landing offline demo — simulated quota, workspace, and app-server. No account or model.');
  mkdirSync(home);
  writeFileSync(join(cwd, 'app-server'), 'import(' + JSON.stringify(fixture.href) + ');\n');

  console.log('\nStart a task: draft a release note.');
  const started = run('start', '--prompt', 'Draft a release note.');
  const paused = JSON.parse(run('status').stdout);
  assert.equal(paused.status, 'paused');
  assert.match(started.stderr, /20% remaining.*Checkpoint requested/);
  assert.match(started.stderr, /10% remaining.*Pause requested/);
  assert.deepEqual(paused.warnings.map(w => w.handoff), [false, true]);
  assert.deepEqual(paused.warnings.map(warning => warning.status), ['accepted', 'accepted']);
  assert.ok(started.stdout.includes('[Checkpoint saved] ' + paused.checkpoint));
  console.log('20% remaining: budget warning accepted.');
  console.log('10% remaining: orderly pause requested and checkpoint saved.');

  console.log('\nSimulate edits while paused: change the draft and remove the outline.');
  writeFileSync(join(cwd, 'draft.md'), editedDraft);
  rmSync(join(cwd, 'outline.md'));
  const selectedRun = ['--run', paused.id];
  const before = contents();
  console.log('\nRead the checkpoint summary (status --summary):');
  console.log(run('status', ...selectedRun, '--summary').stdout.trimEnd());
  assert.deepEqual(contents(), before, 'Summary must leave the workspace and saved run unchanged');
  console.log('\nCompare checkpoint files (status --files):');
  console.log(run('status', ...selectedRun, '--files').stdout.trimEnd());
  assert.deepEqual(contents(), before, 'File preview must leave the workspace and saved run unchanged');

  console.log('\nResume after simulated quota recovery: verify the draft and review receipt first.');
  run('resume', ...selectedRun);
  const completed = JSON.parse(run('status', ...selectedRun).stdout);
  assert.equal(completed.status, 'turn-completed');
  assert.notEqual(completed.checkpoint, paused.checkpoint);
  assert.equal(readFileSync(join(cwd, 'review-receipt.txt'), 'utf8'), 'sample review recorded\n');
  assert.equal(readFileSync(join(cwd, 'draft.md'), 'utf8'), editedDraft);
  console.log('Resume completed and saved a new checkpoint. The draft edit stayed intact and the review was not repeated.');
} finally {
  rmSync(cwd, { recursive: true, force: true });
}
