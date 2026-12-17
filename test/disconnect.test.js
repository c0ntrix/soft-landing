import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

test('a disconnect preserves the checkpoint and resumes without replaying an unconfirmed action', t => {
  const cwd = mkdtempSync(join(tmpdir(), 'soft-landing-disconnect-'));
  t.after(() => rmSync(cwd, { force: true, recursive: true }));

  const cli = fileURLToPath(new URL('../src/cli.js', import.meta.url));
  const fixture = new URL('./fixtures/disconnect-server.js', import.meta.url);
  // With Node as CODEX_BIN, the CLI's literal app-server argument becomes this script's filename.
  writeFileSync(join(cwd, 'app-server'), 'import(' + JSON.stringify(fixture.href) + ');\n');
  function run(command, ...args) {
    const result = spawnSync(process.execPath, [cli, command, '--cwd', cwd, ...args], {
      cwd,
      env: { CODEX_BIN: process.execPath },
      encoding: 'utf8',
      timeout: 10000,
      windowsHide: true,
    });
    assert.ifError(result.error);
    return result;
  }

  const goal = 'Test disconnect recovery';
  const nextStep = 'Inspect the action log before proceeding';
  const started = run('start', '--prompt', goal);
  assert.equal(started.status, 2, started.stderr);
  assert.match(started.stderr, /App-server disconnected \(17\)/);
  assert.equal(readFileSync(join(cwd, 'action.log'), 'utf8'), 'record simulated action\n');

  const listed = run('status');
  assert.equal(listed.status, 0, listed.stderr);
  const { id } = JSON.parse(listed.stdout);
  const status = () => {
    const result = run('status', '--run', id);
    assert.equal(result.status, 0, result.stderr);
    return JSON.parse(result.stdout);
  };
  const interrupted = status();
  assert.equal(interrupted.status, 'needs-attention');
  assert.equal(interrupted.nextStep, nextStep);
  assert.equal(interrupted.tools?.action?.status, 'outcome-unknown', 'status exposes the unconfirmed action');
  const readCheckpoint = name => JSON.parse(readFileSync(join(cwd, '.soft-landing', 'runs', id, name), 'utf8'));
  const checkpoint = readCheckpoint(interrupted.checkpoint);
  assert.equal(checkpoint.source, 'agent');
  assert.equal(checkpoint.goal, goal);
  assert.deepEqual(checkpoint.completed, ['Saved recovery progress']);
  assert.equal(checkpoint.nextStep, nextStep);

  const resumed = run('resume', '--run', id);
  assert.equal(resumed.status, 0, resumed.stderr);
  assert.equal(readFileSync(join(cwd, 'action.log'), 'utf8'), 'record simulated action\n', 'resume does not run the action again');
  const input = readFileSync(join(cwd, 'resume-input.txt'), 'utf8');
  const handoff = JSON.parse(input.split('\n').find(line => line.startsWith('{')));
  assert.deepEqual(handoff.checkpoint, checkpoint);
  assert.equal(handoff.uncertainTools?.action?.status, 'outcome-unknown');
  assert.equal(handoff.uncertainTools.action.command, 'record simulated action');

  const afterResume = status();
  assert.equal(afterResume.status, 'turn-completed');
  assert.equal(afterResume.checkpoint, interrupted.checkpoint);
  assert.deepEqual(readCheckpoint(afterResume.checkpoint), checkpoint);
  assert.equal(afterResume.nextStep, nextStep);
  assert.equal(afterResume.tools?.action?.status, 'outcome-unknown');
});
