// Optional real CLI check. Isolated skill home; no model or account mutation.
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import { dirname, join, resolve } from 'node:path';
import { realpathSync } from 'node:fs';
const [app, codexHome, cwd] = process.argv.slice(2).map(p => resolve(p));
const { AppServer } = await import(pathToFileURL(join(app, 'src/rpc.js')));
process.env.CODEX_HOME = codexHome;
const rpc = new AppServer();
try {
  await rpc.initialize();
  const result = await rpc.request('skills/list', { cwds: [cwd], forceReload: true });
  const skill = result.data?.flatMap(item => item.skills || []).find(item => item.name === 'soft-landing');
  assert.ok(skill, 'Installed skill must be discovered by the real Codex CLI');
  const folder = realpathSync(dirname(app));
  assert.equal(folder, realpathSync(join(codexHome, 'skills/soft-landing')));
  assert.equal(realpathSync(skill.path), join(folder, 'SKILL.md'));
  assert.equal(skill.interface?.displayName, 'Soft Landing');
  for (const [field, file] of [['iconSmall', 'mark.svg'], ['iconLarge', 'mark.png']]) {
    assert.ok(skill.interface[field], `Codex did not resolve ${field}`);
    assert.equal(realpathSync(skill.interface[field]), join(folder, 'assets', file));
  }
  console.log('Real Codex discovered Soft Landing and both installed skill icons.');
} finally { await rpc.close(); }
