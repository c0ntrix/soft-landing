import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Readable } from 'node:stream';
import { loadConfig, pluginSettings } from '#app/config.js';
import { readSmallJson } from '#app/inputs.js';
import { quotaHook } from '../skills/codex/quota.mjs';

test('the shipped example keeps the same policy as starting without a config file', () => {
  const example = fileURLToPath(new URL('../soft-landing.example.json', import.meta.url));
  assert.deepEqual(loadConfig(example), loadConfig());
});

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

test('Codex settings and chat data follow a profile alias before ".."', { skip: process.platform === 'win32' }, async t => {
  const root = mkdtempSync(join(tmpdir(), 'soft-landing-alias-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const profile = join(root, 'profile');
  mkdirSync(join(profile, 'child'), { recursive: true });
  symlinkSync(join(profile, 'child'), join(root, 'alias'));
  const home = root + '/alias/..';
  const env = { CODEX_HOME: home, PLUGIN_DATA: home + '/data' };
  writeFileSync(join(profile, 'soft-landing.json'), '{"onMentionOnly":true,"warningRemaining":40,"handoffRemaining":25}');
  writeFileSync(join(root, 'soft-landing.json'), '{"onMentionOnly":false}');
  mkdirSync(join(root, 'data'));

  const reads = [];
  function run(event, turn, prompt) {
    const data = { hook_event_name: event, session_id: 'chat', turn_id: turn, prompt };
    const input = Readable.from([Buffer.from(JSON.stringify(data))]);
    return quotaHook(event, { env, input, now: () => 1000, check: config => {
      reads.push([config.warningRemaining, config.handoffRemaining]);
      return { health: 'fresh', windows: [{ remaining: 90 }] };
    } });
  }
  await run('UserPromptSubmit', 'one', 'Hello');
  assert.deepEqual(reads, []);
  await run('UserPromptSubmit', 'two', 'Use Soft Landing. Fix the tests.');
  assert.deepEqual(reads, [[40, 25]]);
  env.PLUGIN_DATA = join(profile, 'data');
  await run('PostToolUse', 'two');
  assert.equal(reads.length, 1, 'the same turn uses the saved cooldown');
  await run('UserPromptSubmit', 'three', 'Continue.');
  assert.equal(reads.length, 2, 'the same chat stays active under its canonical path');
  assert.deepEqual(readdirSync(join(root, 'data')), []);
});

test('a missing parent step or linked data folder cannot redirect Codex checks', { skip: process.platform === 'win32' }, async t => {
  const root = mkdtempSync(join(tmpdir(), 'soft-landing-invalid-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  writeFileSync(join(root, 'soft-landing.json'), '{"onMentionOnly":true}');
  assert.throws(() => pluginSettings({ CODEX_HOME: root + '/missing/..' }), /Could not read the plugin thresholds/);
  mkdirSync(join(root, 'child'));
  mkdirSync(join(root, 'other'));
  symlinkSync(join(root, 'other'), join(root, 'linked'));
  const event = 'UserPromptSubmit';
  const data = { hook_event_name: event, session_id: 'chat', turn_id: 'one', prompt: 'Use Soft Landing.' };
  for (const dir of ['/missing/../data', '/child/../linked']) {
    const env = { CODEX_HOME: root, PLUGIN_DATA: root + dir };
    const input = Readable.from([Buffer.from(JSON.stringify(data))]);
    const result = await quotaHook(event, { env, input, check: () => assert.fail('Unexpected quota read') });
    assert.match(result.systemMessage, /could not verify activation/);
  }
  assert.equal(existsSync(join(root, 'missing')), false);
  assert.equal(existsSync(join(root, 'data')), false);
  assert.deepEqual(readdirSync(join(root, 'other')), []);
});
