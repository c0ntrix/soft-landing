import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

test('the offline benchmark distinguishes named warnings, missing evidence and known success', t => {
  const temp = mkdtempSync(join(tmpdir(), 'soft-landing-benchmark-test-'));
  t.after(() => rmSync(temp, { recursive: true, force: true }));
  const script = fileURLToPath(new URL('../scripts/benchmark.js', import.meta.url));
  const result = spawnSync(process.execPath, [script], {
    // Each of seven cases makes four sequential CLI calls with its own
    // 15-second deadline. Keep a last-resort guard outside that total.
    cwd: temp, encoding: 'utf8', windowsHide: true, timeout: 8 * 60_000,
    env: { TMPDIR: temp, TMP: temp, TEMP: temp, CODEX_BIN: join(temp, 'must-not-use'), SystemRoot: process.env.SystemRoot || '' },
  });
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /^Soft Landing \d+\.\d+\.\d+/m);
  const rows = result.stdout.split('\n').filter(line => /\s+[01]\s+/.test(line));
  assert.deepEqual(rows.map(line => line.replace(/\s+/g, ' ')), [
    'Result lost after write 1 verify verify',
    'Exit 130 after write 1 verify verify',
    'First seen at turn end 1 verify verify',
    'First seen in resumed history 1 - verify',
    'No tool events or history 1 - gap only',
    'Stopped before write 0 verify verify',
    'Success reported live 1 - -',
  ]);
  assert.match(result.stdout, /3\/5 cases offline and 4\/5 on resume/);
  assert.deepEqual(readdirSync(temp), []);
});
