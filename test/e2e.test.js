import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const harness = fileURLToPath(new URL('../scripts/e2e.js', import.meta.url));
const fixture = new URL('./fixtures/e2e-server.js', import.meta.url);
for (const [scenario, error] of [
  ['success', null],
  ['wrong-turn', /without a confirmed handoff/],
  ['early-checkpoint', /fresh checkpoint after the accepted critical steer/],
  ['unfinished-command', /fresh checkpoint after the accepted critical steer/],
  ['early-write', /phase2.txt existed before resume/],
  ['early-attempt', /Second command started before resume/],
  ['failed-write', /Expected successful second command/],
  ['touched-first', /phase1 changed on resume/],
]) {
  test('offline e2e harness: ' + scenario, t => {
    const cwd = mkdtempSync(join(tmpdir(), 'soft-landing-e2e-test-'));
    t.after(() => rmSync(cwd, { recursive: true, force: true }));
    // No inherited credentials, Codex home or CLI lookup. Node runs a local fixture.
    writeFileSync(join(cwd, 'app-server'), 'import(' + JSON.stringify(fixture.href) + ');\n');
    const result = spawnSync(process.execPath, [harness], {
      cwd, encoding: 'utf8', windowsHide: true, timeout: 15000,
      env: { CODEX_BIN: process.execPath, E2E_SCENARIO: scenario, HOME: cwd, USERPROFILE: cwd, CODEX_HOME: cwd, SystemRoot: process.env.SystemRoot || '' },
    });
    assert.ifError(result.error);
    assert.equal(result.status, error ? 1 : 0, result.stderr);
    if (error) assert.match(result.stderr, error);
    else assert.match(result.stdout, /E2E PASS/);
  });
}
