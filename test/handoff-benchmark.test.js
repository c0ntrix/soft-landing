import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

test('offline handoff benchmark checks file contents and existence independently of Git status', t => {
  const temp = mkdtempSync(join(tmpdir(), 'handoff test '));
  t.after(() => rmSync(temp, { recursive: true, force: true }));
  const env = {
    PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, TMPDIR: temp, TMP: temp, TEMP: temp,
    HOME: temp, USERPROFILE: temp, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: join(temp, '.gitconfig'),
  };
  const options = { cwd: temp, env, windowsHide: true, encoding: 'utf8', timeout: 30000 };
  if (spawnSync('git', ['--version'], options).error?.code === 'ENOENT') return t.skip('Git unavailable');
  // Neither a caller's profile nor its active index should affect the fixture.
  writeFileSync(env.GIT_CONFIG_GLOBAL, '[invalid config\n');
  env.GIT_INDEX_FILE = join(temp, 'caller-index');
  const script = fileURLToPath(new URL('../scripts/handoff-benchmark.js', import.meta.url));
  const result = spawnSync(process.execPath, [script], options);
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr);
  const rows = result.stdout.split('\n').filter(line => line.includes(' -> '));
  assert.deepEqual(rows.map(line => line.replace(/\s+/g, ' ')), [
    'guide.md clean edit yes .. -> .M yes yes changed',
    'old.md clean delete yes .. -> .D yes yes missing',
    'parser.js dirty edit yes .M -> .M yes yes changed',
    'config.js dirty revert yes .M -> .. yes yes changed',
    'style.css staged edit yes M. -> MM yes yes changed',
    'draft.md untracked edit yes ?? -> ?? yes yes changed',
    'report.txt absent create yes .. -> ?? yes yes created',
    'LICENSE clean keep no .. -> .. no no unchanged',
    'test.js dirty keep no .M -> .M no no unchanged',
    'index.js staged unstage no M. -> .M no no unchanged',
    'ideas.md untracked keep no ?? -> ?? no no unchanged',
  ]);
  assert.match(result.stdout, /Git XY flagged 5\/7 differing files and 1\/4 unchanged files/);
  assert.match(result.stdout, /Git commit flagged 7\/7 differing files and 0\/4 unchanged files/);
  assert.match(result.stdout, /Git patch flagged 7\/7 differing files and 0\/4 unchanged files/);
  assert.match(result.stdout, /Soft Landing flagged 7\/7 differing files and 0\/4 unchanged files/);
  assert.deepEqual(readdirSync(temp), ['.gitconfig']);
});
