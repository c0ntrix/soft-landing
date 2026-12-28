import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

test('matching review evidence survives a draft edit, while missing or unrelated receipts stay unknown', t => {
  const temp = mkdtempSync(join(tmpdir(), 'recovery test '));
  t.after(() => rmSync(temp, { recursive: true, force: true }));
  const env = { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, TMPDIR: temp, TMP: temp, TEMP: temp };
  const options = { cwd: temp, env, encoding: 'utf8', windowsHide: true, timeout: 120000 };
  if (spawnSync('git', ['--version'], options).error?.code === 'ENOENT') return t.skip('Git unavailable');
  const script = fileURLToPath(new URL('../scripts/recovery-benchmark.js', import.meta.url));
  const result = spawnSync(process.execPath, [script], options);
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(result.stdout.trim().split('\n').slice(2, -1), [
    'Control | yes | unchanged | unchanged | v2.3 | release-42/v2.3 | queued',
    'Edited draft | yes | changed | changed | v2.4 | release-42/v2.3 | queued',
    'Other task | yes | changed | changed | v2.4 | release-43/v2.3 | unknown',
    'Other version | yes | changed | changed | v2.4 | release-42/v2.2 | unknown',
    'No receipt after write | yes | changed | changed | v2.4 | missing | unknown',
    'Stopped before write | no | changed | changed | v2.4 | missing | unknown',
  ]);
  assert.deepEqual(readdirSync(temp), []);
});
