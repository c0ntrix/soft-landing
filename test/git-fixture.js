import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';

export function gitFixture(t, cwd) {
  // Git for Windows cannot read Node's device path for the null device.
  const env = {
    PATH: process.env.PATH, SystemRoot: process.env.SystemRoot,
    GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: join(cwd, 'absent.gitconfig'),
  };
  const git = (...args) => spawnSync('git', args, { cwd, env, windowsHide: true, encoding: 'utf8', timeout: 10000 });
  const init = git('init', '--quiet', '--template=');
  if (init.error?.code === 'ENOENT') { t.skip('Git unavailable'); return; }
  assert.equal(init.status, 0, init.stderr);
  return git;
}
