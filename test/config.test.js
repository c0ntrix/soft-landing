import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadConfig, pluginSettings } from '#app/config.js';
import { readSmallJson } from '#app/inputs.js';

test('duplicate settings cannot silently widen access or change quota policy', t => {
  const home = mkdtempSync(join(tmpdir(), 'soft-landing-config-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const file = join(home, 'soft-landing.json');
  const plugin = () => pluginSettings({ CODEX_HOME: home });
  writeFileSync(file, '{"sandbox":"read-only","sandb\\u006fx":"workspace-write"}');
  assert.throws(() => loadConfig(file), /Duplicate JSON field/);
  writeFileSync(file, '{"onMentionOnly":true,"onMentionOnly":false}');
  assert.throws(plugin, /Could not read the plugin thresholds/);
  const day = '{"warningRemaining":30,"handoffRemaining":20,"handoffRemaining":5}';
  writeFileSync(file, '{"weekdayThresholds":{"timeZone":"UTC","days":{"mon":' + day + '}}}');
  assert.throws(() => loadConfig(file), /Duplicate JSON field/);
  assert.throws(plugin, /Could not read the plugin thresholds/);
  writeFileSync(file, '\uFEFF{"onMentionOnly":true}');
  assert.equal(plugin().onMentionOnly, true);
  const cache = [{ level: 'ok' }, { level: 'pause' }];
  writeFileSync(file, JSON.stringify(cache));
  assert.deepEqual(readSmallJson(file), cache);
});
