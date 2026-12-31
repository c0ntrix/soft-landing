import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { cpSync, mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { basename, delimiter, dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { Readable } from 'node:stream';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { checkProfile, quotaHook } from '../skills/codex/quota.mjs';
import { readQuotaOnce } from '#app/doctor.js';
import { defaults } from '#app/config.js';
import { LimitMonitor } from '#app/limits.js';

const prompt = 'UserPromptSubmit', tool = 'PostToolUse';
const payload = (event, turn = 'one', session = 'chat') => JSON.stringify({
  hook_event_name: event, turn_id: turn, session_id: session, cwd: '/private-project',
  prompt: 'private instruction', tool_output: 'private output',
});

function fixture(t) {
  const home = mkdtempSync(join(tmpdir(), 'soft landing plugin '));
  t.after(() => rmSync(home, { force: true, recursive: true }));
  const env = { CODEX_HOME: home, PLUGIN_DATA: join(home, 'plugin data') };
  let clock = Date.now(), reads = 0;
  async function run(event, remaining, turn, session, raw = payload(event, turn, session)) {
    const input = Readable.from([Buffer.from(raw)]);
    return quotaHook(event, { env, input, now: () => clock, check: async config => {
      reads++;
      if (typeof remaining === 'function') remaining = await remaining();
      if (remaining === null) throw new Error('private account diagnostic');
      const monitor = new LimitMonitor(config);
      const data = typeof remaining === 'number' ? {
        rateLimits: { limitId: 'private account', primary: { usedPercent: 100 - remaining, windowDurationMins: 300 } },
      } : remaining;
      return monitor.ingest(data, clock, true);
    } });
  }
  const ask = (text, id, left, session) => run(prompt, left, '', '', JSON.stringify({
    ...JSON.parse(payload(prompt, id, session)), prompt: text,
  }));
  async function delayRead(event) {
    const started = Promise.withResolvers(), reading = Promise.withResolvers();
    const result = run(event, () => { started.resolve(); return reading.promise; });
    await Promise.race([started.promise, result.then(() => assert.fail('Expected a live check'))]);
    return remaining => { reading.resolve(remaining); return result; };
  }
  return { run, ask, delayRead, home, env, reads: () => reads, advance: ms => { clock += ms; } };
}

test('the plugin checks each prompt, blocks before dispatch and reopens after a reset', async t => {
  const { run, reads } = fixture(t);
  const warning = await run(prompt, 15);
  assert.match(warning.systemMessage, /15% remaining/);
  assert.equal(warning.hookSpecificOutput.hookEventName, prompt);
  assert.match(warning.hookSpecificOutput.additionalContext, /this turn only/);
  assert.equal(warning.decision, undefined);
  const held = await run(prompt, 5, 'next-turn');
  assert.equal(held.decision, 'block');
  assert.match(held.reason, /didn’t run or save\.\nIf work began, check what ran\.\nIf not, resend when quota recovers/);
  assert.match(held.reason, /recovers\.\n\.soft-landing\/runs\/<ID>\/notes\.txt\nCheck files with status --pick\.$/);
  assert.ok(held.reason.split('\n').slice(-5).every(line => line.length <= 35));
  assert.equal(held.hookSpecificOutput, undefined);
  assert.deepEqual(await run(prompt, 90, 'after-reset'), {});
  assert.equal(reads(), 3);
});

test('only an explicit invitation can start checks in one chat, including the inviting prompt', async t => {
  const { run, reads, env, home } = fixture(t);
  writeFileSync(join(home, 'soft-landing.json'), '{"onMentionOnly":true}');
  env.SOFT_LANDING_THRESHOLDS = '30/15';
  const ask = (text, remaining = 14, extra = {}) => run(prompt, remaining, '', '', JSON.stringify({
    ...JSON.parse(payload(prompt, 'one', 'private session')), prompt: text, ...extra,
  }));
  for (const text of ['Explain Use Soft Landing.', 'Use Soft Landing as the title.', 'Use Soft Landing.js',
    '"Use Soft Landing."', 'Use Soft Landing: false', 'Use Soft Landing\nas the title.']) {
    assert.deepEqual(await ask(text), {});
  }
  assert.deepEqual(await ask('Use Soft Landing.', 12, { agent_id: 'child' }), {});
  assert.deepEqual(await run(tool, 2, '', '', JSON.stringify({
    ...JSON.parse(payload(tool, 'one', 'private session')), prompt: 'Use Soft Landing.', tool_output: 'Use Soft Landing.',
  })), {});
  assert.equal(reads(), 0);
  assert.deepEqual(readdirSync(home), ['soft-landing.json']);
  const invited = await ask('Use Soft Landing. Fix the login timeout.');
  assert.equal(invited.decision, 'block');
  assert.match(invited.reason, /Selected chats[\s\S]*Ask to save at 30% · Hold prompts at 15%[\s\S]*14% remaining/);
  assert.deepEqual(await run(prompt, 3, 'two', 'elsewhere'), {});
  assert.match((await run(prompt, 24, 'two', 'private session')).systemMessage, /24%/);
  assert.match((await run(tool, 3, 'two', 'private session')).systemMessage, /pause/);
  assert.match((await ask('  use soft landing.\nNext task', 88)).systemMessage, /Selected chats[\s\S]*88% remaining[\s\S]*Ask to save at 30% · Hold prompts at 15%/);
  assert.equal(reads(), 4);
  const markers = readdirSync(env.PLUGIN_DATA).filter(name => name.startsWith('active-'));
  assert.equal(markers.length, 1);
  assert.match(markers[0], /^active-[\da-f]{64}$/);
  assert.deepEqual(readdirSync(join(env.PLUGIN_DATA, markers[0])), []);
  assert.doesNotMatch(readFileSync(join(env.PLUGIN_DATA, 'recent-checks.json'), 'utf8'), /private|session|timeout|login/);
  env.SOFT_LANDING_CODEX = 'off';
  assert.deepEqual(await ask('Use Soft Landing.'), {});
  assert.equal(reads(), 4);
});

test('an explicit check shows the measured window and its effective limits without a second read', async t => {
  const { home, ask, run, reads } = fixture(t);
  const all = await ask('Use Soft Landing', 'all', 68);
  assert.deepEqual(all, { systemMessage:
    'Soft Landing · All chats\nDefault Codex profile · 5h · 68% remaining.\nAsk to save at 15% · Hold prompts at 5%.' });
  assert.deepEqual(await run(prompt, 68, 'ordinary'), {});
  assert.equal(reads(), 2);

  const days = Object.fromEntries('mon tue wed thu fri sat sun'.split(' ').map(day =>
    [day, { warningRemaining: 35.2, handoffRemaining: 25.1 }]));
  writeFileSync(join(home, 'soft-landing.json'), JSON.stringify({
    onMentionOnly: true, weekdayThresholds: { timeZone: 'Europe/Berlin', days },
  }));
  const twoWindows = remaining => ({ rateLimits: { limitId: 'private profile',
    primary: { windowDurationMins: 300, usedPercent: 100 - remaining },
    secondary: { windowDurationMins: 10080, usedPercent: 77 },
  } });
  const healthy = await ask('Use Soft Landing', 'week', twoWindows(80));
  assert.match(healthy.systemMessage, /Selected chats[\s\S]*7d · 23% remaining.\nAsk to save at 10% · Hold prompts at 3%/);
  const low = await ask('Use Soft Landing', 'short', twoWindows(30));
  assert.match(low.systemMessage, /5h · 30% remaining.\nAsk to save at 35.2% · Hold prompts at 25.1%/);
  assert.equal(low.hookSpecificOutput, undefined);
  assert.doesNotMatch(JSON.stringify([healthy, low]), /private/);
  const unavailable = await ask('Use Soft Landing', 'offline', null);
  assert.match(unavailable.systemMessage, /could not check/);
  assert.doesNotMatch(unavailable.systemMessage, /%/);
  assert.equal(reads(), 5);
});

test('a prefixed task confirms the mode and thresholds in either mode in one check', async t => {
  for (const [mode, selected] of [['Selected chats', true], ['All chats', false]]) {
    const { ask, env, home, reads } = fixture(t);
    writeFileSync(join(home, 'soft-landing.json'), JSON.stringify({ onMentionOnly: selected }));
    env.SOFT_LANDING_THRESHOLDS = '30/15';
    const task = 'Use Soft Landing. Fix the login timeout.';
    for (const left of [78, 30, 15]) {
      const reply = await ask(task, 'task-' + left, left);
      const message = reply.reason ?? reply.systemMessage;
      assert.ok(message?.includes(mode), `${mode} at ${left}%`);
      assert.ok(message.includes(left + '% remaining.'));
      assert.match(message, /Ask to save at 30% · Hold prompts at 15%/);
      assert.equal(reply.decision, left === 15 ? 'block' : undefined);
      if (left === 30) assert.match(reply.hookSpecificOutput.additionalContext, /Save at the next safe point/);
      else assert.equal(reply.hookSpecificOutput, undefined);
    }
    assert.deepEqual(await ask('Run the tests.', 'ordinary', 78), {});
    assert.equal(reads(), 4);
  }
});

test('a setup check identifies the chat mode when a reading fails or holds the prompt', async t => {
  for (const [mode, selected] of [['Selected chats', true], ['All chats', false]]) {
    const { ask, env, home, reads } = fixture(t);
    writeFileSync(join(home, 'soft-landing.json'), JSON.stringify({ onMentionOnly: selected }));
    env.SOFT_LANDING_THRESHOLDS = '30/15';
    const unavailable = await ask('Use Soft Landing', 'offline', null);
    assert.ok(unavailable.systemMessage.includes(mode));
    assert.match(unavailable.systemMessage, /No automatic pause/);
    assert.doesNotMatch(unavailable.systemMessage, /%/);
    const held = await ask('Use Soft Landing', 'hold', 14);
    assert.equal(held.decision, 'block');
    assert.equal(held.systemMessage, undefined);
    assert.ok(held.reason.includes(mode));
    assert.match(held.reason, /Hold prompts at 15%[\s\S]*Default Codex profile\n5h · 14% remaining[\s\S]*status --pick/);
    assert.equal(held.reason.match(/14% remaining/g).length, 1);
    assert.equal(reads(), 2);
  }
});

test('a rounded display cannot imply an admitted invitation should have been held', async t => {
  const { ask } = fixture(t);
  const admitted = await ask('Use Soft Landing', 'admit', 5.0000000001);
  assert.match(admitted.systemMessage, />5% remaining/);
  assert.equal(admitted.decision, undefined);
  const held = await ask('Use Soft Landing', 'hold', 4.9999999999);
  assert.equal(held.decision, 'block');
  assert.match(held.reason, /<5% remaining/);
});

test('the standalone invitation and both shipped prompts activate a selected Codex chat', async t => {
  const { run, home } = fixture(t);
  writeFileSync(join(home, 'soft-landing.json'), '{"onMentionOnly":true}');
  const yaml = readFileSync(new URL('../skills/soft-landing/agents/openai.yaml', import.meta.url), 'utf8');
  const manifest = JSON.parse(readFileSync(new URL('../skills/.codex-plugin/plugin.json', import.meta.url)));
  const prompts = ['Use Soft Landing', '  USE soft landing\r\n', JSON.parse(yaml.match(/^\s*default_prompt: (.+)$/m)[1]),
    manifest.interface.defaultPrompt];
  for (const [i, text] of prompts.entries()) {
    const raw = JSON.stringify({ ...JSON.parse(payload(prompt, 'one', 'session-' + i)), prompt: text });
    assert.match((await run(prompt, 80, '', '', raw)).systemMessage, /Selected chats[\s\S]*% remaining/);
    assert.equal((await run(prompt, 5, 'two', 'session-' + i)).decision, 'block');
  }
});

test('unknown activation never starts checks for an unrelated chat', async t => {
  const { run, reads, env, home } = fixture(t);
  const file = join(home, 'soft-landing.json');
  writeFileSync(file, '{"onMentionOnly":"true"}');
  assert.match((await run(prompt, 1)).systemMessage, /activation/);
  writeFileSync(file, '{"onMentionOnly":true}');
  assert.match((await run(prompt, 1, '', '')).systemMessage, /activation/);
  const large = 'x'.repeat(4 * 1024 * 1024 + 1);
  assert.match((await run(tool, 2, '', '', large)).systemMessage, /activation.*4 MiB.*short prompt/);
  const raw = JSON.stringify({ ...JSON.parse(payload(prompt)), prompt: 'Use Soft Landing. ' + large });
  assert.match((await run(prompt, 2, '', '', raw)).systemMessage, /activation.*4 MiB.*short prompt/);
  assert.deepEqual(await run(prompt, 2), {});
  writeFileSync(env.PLUGIN_DATA, 'private');
  assert.match((await run(prompt, 2)).systemMessage, /activation/);
  assert.equal(readFileSync(env.PLUGIN_DATA, 'utf8'), 'private');
  assert.equal(reads(), 0);
});

function checkMarkers(dir, count) {
  const entries = readdirSync(dir);
  assert.ok(entries.includes('recent-checks.json'));
  const names = entries.filter(name => name !== 'recent-checks.json');
  assert.equal(names.length, count);
  for (const name of names) {
    assert.match(name, /^paused-[a-f0-9]{64}$/);
    assert.deepEqual(readdirSync(join(dir, name)), []);
  }
}

test('a large tool reply can pause the selected chat and still remind it after the reset', async t => {
  const { run, reads, env, home } = fixture(t);
  writeFileSync(join(home, 'soft-landing.json'), '{"onMentionOnly":true}');
  const session = 'chat with \\" and 🪂';
  const base = { hook_event_name: tool, session_id: session, turn_id: 'tool' };
  const invited = JSON.stringify({ ...base, hook_event_name: prompt, prompt: 'Use Soft Landing. Write a draft.' });
  assert.match((await run(prompt, 20, '', '', invited)).systemMessage, /20% remaining/);
  const output = 'a\\b"c\\'.repeat(650000) + '","session_id":"other","agent_id":"x';
  const raw = extra => JSON.stringify({ tool_response: { data: output, private: 'never cache' }, ...base, ...extra });
  assert.deepEqual(await run(tool, 3, '', '', raw({ session_id: 'other' })), {});
  assert.equal(reads(), 1);
  const result = await run(tool, 3, '', '', raw({}));
  assert.match(result.hookSpecificOutput?.additionalContext ?? '', /Save now and end this turn/);
  assert.doesNotMatch(JSON.stringify(result), /private|other|never cache/);
  assert.equal((await run(prompt, 3, 'retry', session)).decision, 'block');
  assert.match((await run(prompt, 80, 'next', session)).hookSpecificOutput.additionalContext, /verify the last action/);
  assert.deepEqual(await run(prompt, 80, 'later', session), {});
  assert.doesNotMatch(readFileSync(join(env.PLUGIN_DATA, 'recent-checks.json'), 'utf8'), /never cache|private|other|agent_id/);
});

test('a trailing attachment can be elided even when the remaining tool event is exactly 4 MiB', async t => {
  const { run, reads, home } = fixture(t);
  writeFileSync(join(home, 'soft-landing.json'), '{"onMentionOnly":true}');
  await run(prompt, 15, '', '', JSON.stringify({ ...JSON.parse(payload(prompt)), prompt: 'Use Soft Landing.' }));
  const header = { ...JSON.parse(payload(tool)), rows: Array(4083).fill('x'.repeat(1024)) };
  const compact = JSON.stringify({ ...header, attachment: '' });
  const padding = ' '.repeat(4 * 1024 * 1024 - Buffer.byteLength(compact));
  const large = padding + JSON.stringify({ ...header, attachment: 'x'.repeat(5120) });
  assert.match((await run(tool, 1, '', '', ' ' + large)).systemMessage, /activation.*4 MiB/);
  assert.equal(reads(), 1);
  assert.match((await run(tool, 1, '', '', large)).systemMessage, /pause/);
  assert.equal(reads(), 2);
});

test('elision cannot make a malformed oversized result identify a selected chat', async t => {
  const { run, reads, home } = fixture(t);
  writeFileSync(join(home, 'soft-landing.json'), '{"onMentionOnly":true}');
  await run(prompt, 15, '', '', JSON.stringify({ ...JSON.parse(payload(prompt)), prompt: 'Use Soft Landing.' }));
  const prefix = Buffer.from('{"tool_response":"' + 'x'.repeat(4 * 1024 * 1024));
  const tail = Buffer.from('",' + payload(tool).slice(1));
  for (const invalid of ['\\a', '\\uf00?', '\n', Buffer.of(0xff)]) {
    const raw = Buffer.concat([prefix, Buffer.from(invalid), tail]);
    assert.match((await run(tool, 3, '', '', raw)).systemMessage, /activation.*4 MiB/);
  }
  assert.equal(reads(), 1);
  assert.deepEqual(await run(prompt, 80, 'next'), {});
});

test('identity after a large split tool string keeps a child separate from its parent', async t => {
  const { run, env } = fixture(t);
  const raw = Buffer.from(JSON.stringify({
    tool_response: ['🪂'.repeat(1100000) + '\\\\"', { session_id: 'unrelated' }],
    ...JSON.parse(payload(tool)), agent_id: 'background child',
  }));
  const check = async config => new LimitMonitor(config).ingest({ rateLimits: { primary: { usedPercent: 97 } } }, Date.now(), true);
  // Split inside a multi-byte character and across a run of JSON backslashes.
  const first = raw.indexOf('🪂') + 1;
  const second = raw.indexOf('\\\\') + 1;
  const input = Readable.from([raw.subarray(0, first), raw.subarray(first, second), raw.subarray(second)]);
  assert.match((await quotaHook(tool, { env, input, check })).systemMessage, /pause/);
  assert.deepEqual(await run(prompt, 80, 'other'), {});
  assert.deepEqual(await run(prompt, 80, 'other', 'unrelated'), {});
  assert.match((await run(tool, 3)).systemMessage, /pause/);
  assert.match((await run(prompt, 80, 'next')).hookSpecificOutput.additionalContext, /verify the last action/);
});

test('a pause before the first turn ID can still leave a reminder for this chat', async t => {
  const { run } = fixture(t);
  const raw = JSON.stringify({ hook_event_name: tool, session_id: 'chat' });
  assert.match((await run(tool, 5, '', '', raw)).systemMessage, /pause/);
  assert.match((await run(prompt, 90, 'first')).hookSpecificOutput.additionalContext, /verify the last action/);
  assert.deepEqual(await run(prompt, 90, 'second'), {});
});

test('only the next admitted prompt in an interrupted chat gets a recovery hint', async t => {
  const { run, env, advance } = fixture(t);
  await run(tool, 3, 'tool-turn');
  assert.equal((await run(prompt, 3, 'blocked')).decision, 'block');
  advance(7 * 86400000);
  assert.deepEqual(await run(prompt, 99, 'new', 'other'), {});
  const child = JSON.stringify({ ...JSON.parse(payload(prompt)), agent_id: 'child' });
  assert.deepEqual(await run(prompt, 99, '', '', child), {});
  checkMarkers(env.PLUGIN_DATA, 1);

  const replies = await Promise.all(['one', 'two'].map(id => run(prompt, 99, id)));
  assert.equal(replies.filter(r => r.hookSpecificOutput).length, 1);
  const hint = replies.find(r => r.hookSpecificOutput).hookSpecificOutput;
  assert.equal(hint.hookEventName, prompt);
  assert.match(hint.additionalContext, /Only if the user.*verify the last action.*save may be missing/);
  assert.doesNotMatch(hint.additionalContext, /private|tool-turn|reset/i);
  assert.deepEqual(await run(prompt, 99, 'three'), {});
  checkMarkers(env.PLUGIN_DATA, 0);
});

test('turning on checks by itself leaves the reminder for the next task', async t => {
  const { run, ask, home, env } = fixture(t);
  await run(tool, 3, 'earlier');
  writeFileSync(join(home, 'soft-landing.json'), '{"onMentionOnly":true}');
  assert.equal((await ask('Use Soft Landing', 'held', 3)).decision, 'block');
  const markers = () => readdirSync(env.PLUGIN_DATA).filter(name => name.startsWith('paused-'));
  const paused = markers();
  assert.equal(paused.length, 1);
  const low = await ask('Use Soft Landing', 'low', 15);
  assert.match(low.systemMessage, /Selected chats[\s\S]*15% remaining/);
  assert.equal(low.hookSpecificOutput, undefined);
  assert.deepEqual(await run(tool, 15, 'low'), {});
  for (const text of ['Use Soft Landing', '  USE soft landing. \n']) {
    const reply = await ask(text, 'on', 85);
    assert.match(reply.systemMessage, /Selected chats[\s\S]*% remaining/);
    assert.equal(reply.hookSpecificOutput, undefined);
    assert.deepEqual(markers(), paused);
  }
  const resume = await ask('Use Soft Landing. Continue.', 'task', 15);
  assert.match(resume.hookSpecificOutput.additionalContext, /verify the last action[\s\S]*15% remaining.*save progress/);
  assert.deepEqual(markers(), []);
  assert.deepEqual(await ask('Continue.', 'again', 85), {});
});

test('a healthy prefixed resume gets both the acknowledgement and the one-time reminder', async t => {
  const { run, ask, home } = fixture(t);
  writeFileSync(join(home, 'soft-landing.json'), '{"onMentionOnly":true}');
  await ask('Use Soft Landing. Fix the bug.', 'work', 18);
  assert.match((await run(tool, 2, 'work')).systemMessage, /pause/);
  const next = await ask('Use Soft Landing. Continue.', 'resume', 85);
  assert.match(next.systemMessage, /Selected chats[\s\S]*% remaining/);
  assert.match(next.hookSpecificOutput?.additionalContext ?? '', /verify the last action/);
  assert.deepEqual(await run(prompt, 85, 'unrelated'), {});
});

test('steering the same task checks quota again without asking for the same save twice', async t => {
  const { ask, run, reads } = fixture(t);
  const first = await ask('Review the draft.', 'one', 14);
  assert.match(first.hookSpecificOutput.additionalContext, /Save at the next safe point/);
  const steer = await ask('Include chapter two.', 'one', 13);
  assert.match(steer.systemMessage, /13% remaining/);
  assert.doesNotMatch(steer.systemMessage, /Asking Codex/);
  assert.equal(steer.hookSpecificOutput, undefined);
  assert.match((await ask('One more thing.', 'one', null)).systemMessage, /could not check/);
  const check = await ask('Use Soft Landing. Include the notes.', 'one', 12);
  assert.match(check.systemMessage, /All chats[\s\S]*12% remaining/);
  assert.doesNotMatch(check.systemMessage, /Asking Codex/);
  assert.equal(check.hookSpecificOutput, undefined);
  assert.deepEqual(await run(tool, 11, 'one'), {});
  assert.equal((await ask('And the appendix.', 'one', 4)).decision, 'block');
  assert.match((await run(tool, 3, 'one')).hookSpecificOutput.additionalContext, /Save now and end this turn/);
  assert.match((await ask('Continue.', 'fresh', 12)).hookSpecificOutput.additionalContext,
    /verify the last action[\s\S]*Save at the next safe point/);
  assert.equal(reads(), 8);
});

test('a held steer cannot silence the next tool or claim that a save was requested', async t => {
  for (const admitted of [16, 25]) {
    const { run, reads, advance } = fixture(t);
    await run(prompt, 25);
    await run(prompt, admitted);
    const held = await run(prompt, 3);
    assert.equal(held.decision, 'block');
    assert.equal(held.hookSpecificOutput, undefined);
    const pause = await run(tool, 2);
    assert.match(pause.hookSpecificOutput.additionalContext, /Save now and end this turn/);
    assert.equal(reads(), 4);
    assert.deepEqual(await run(tool, 5), {});
    advance(61000);
    assert.deepEqual(await run(tool, 3), {});
    assert.equal(reads(), 5);
    assert.match((await run(prompt, 80, 'resume')).hookSpecificOutput.additionalContext, /verify the last action/);
  }
});

test('a held steer can end active work without a subsequent tool or a save', async t => {
  const { run, ask, advance } = fixture(t);
  await run(prompt, 80);
  const held = await run(prompt, 3);
  assert.match(held.reason, /This prompt didn’t run or save\.\nCheck earlier work before retrying\./);
  advance(7 * 86400000);
  assert.deepEqual(await run(prompt, 80, 'resume', 'different'), {});
  assert.equal((await ask('Use Soft Landing', 'check', 80)).hookSpecificOutput, undefined);
  assert.match((await run(prompt, 80, 'resume')).hookSpecificOutput.additionalContext, /verify the last action/);
  assert.deepEqual(await run(prompt, 80, 'resume-again'), {});
});

test('a held follow-up after eviction or expiry warns about earlier work without assuming an interruption', async t => {
  const readings = (short, week) => ({ rateLimits: {
    primary: { windowDurationMins: 300, usedPercent: 100 - short, resetsAt: 4102444800 },
    secondary: { windowDurationMins: 10080, usedPercent: 100 - week, resetsAt: 4102963200 },
  } });
  for (const selected of [false, true]) {
    for (const expire of [false, true]) {
      const { run, ask, home, env, advance } = fixture(t);
      writeFileSync(join(home, 'soft-landing.json'), JSON.stringify({ onMentionOnly: selected }));
      const start = await ask('Use Soft Landing. Send the review request.', 'one', readings(37, 29));
      assert.equal(start.decision, undefined);
      assert.match(start.systemMessage, /29% remaining[\s\S]*37% remaining/);
      if (expire) advance(6 * 3600000);
      else {
        for (let i = 0; i < 16; i++) await ask('Use Soft Landing.', String(i), 80, 'other');
      }
      const before = readdirSync(env.PLUGIN_DATA);
      const held = await ask('Include the appendix.', 'one', readings(4, 2));
      assert.equal(held.decision, 'block');
      assert.equal(held.hookSpecificOutput, undefined);
      assert.match(held.reason, /7d · 2% remaining\. Resets 2100-01-07[\s\S]*5h · 4% remaining\. Resets 2100-01-01/);
      // Leave space for both readings and the Codex UI on a 40 × 16 terminal.
      const recovery = held.reason.split('\n').slice(-4);
      assert.deepEqual(recovery, [
        'This prompt didn’t run or save.',
        'If work began, check what ran.',
        '.soft-landing/runs/<ID>/notes.txt',
        'Check files with status --pick.',
      ]);
      assert.ok(recovery.every(line => line.length <= 35));
      assert.deepEqual(readdirSync(env.PLUGIN_DATA), before);
      assert.deepEqual(await run(prompt, 80, 'next'), {});
    }
  }
});

test('a standalone check while work is running cannot change the active task into a setup check', async t => {
  for (const left of [14, 3]) {
    const { run, ask, reads } = fixture(t);
    await run(prompt, 25);
    const setup = await ask('Use Soft Landing', 'one', left);
    assert.equal(setup.hookSpecificOutput, undefined);
    if (left === 3) assert.equal(setup.decision, 'block');
    else assert.match(setup.systemMessage, /14% remaining/);
    const pause = await run(tool, 2);
    assert.match(pause.hookSpecificOutput.additionalContext, /Save now and end this turn/);
    assert.equal(reads(), 3);
    assert.match((await run(prompt, 80, 'resume')).hookSpecificOutput.additionalContext, /verify the last action/);
  }
});

test('starting selected checks during earlier work gives a safe fallback without tracking the original prompt', async t => {
  for (const text of ['Use Soft Landing', 'Use Soft Landing. Check what already ran and continue.']) {
    const { run, ask, home, reads } = fixture(t);
    writeFileSync(join(home, 'soft-landing.json'), '{"onMentionOnly":true}');
    assert.deepEqual(await ask('Request this review once.', 'one', 25), {});
    assert.equal(reads(), 0);
    assert.deepEqual(readdirSync(home), ['soft-landing.json']);
    const held = await ask(text, 'one', 3);
    assert.equal(held.decision, 'block');
    assert.match(held.reason, /Check earlier work before retrying/);
    assert.equal(held.hookSpecificOutput, undefined);
    // Without a previous check we cannot assert that a task was in progress.
    assert.deepEqual(await run(prompt, 80, 'fresh'), {});
  }
  const { run, ask, home } = fixture(t);
  writeFileSync(join(home, 'soft-landing.json'), '{"onMentionOnly":true}');
  await ask('Request this review once.', 'one', 25);
  await ask('Use Soft Landing', 'one', 14);
  const pause = await run(tool, 2, 'one');
  assert.match(pause.systemMessage, /check what ran/i);
  assert.match(pause.hookSpecificOutput.additionalContext, /If work was already underway.*verify the last action/);
  assert.doesNotMatch(JSON.stringify(pause), /save|review once/i);
});

test('tool checks on a standalone invitation can warn and pause without asking for a save', async t => {
  const { run, ask, advance, home, env } = fixture(t);
  writeFileSync(join(home, 'soft-landing.json'), '{"onMentionOnly":true}');
  const checkPause = result => {
    assert.match(result.systemMessage, /3% remaining.*pause/);
    assert.match(result.hookSpecificOutput.additionalContext, /end this turn/);
    assert.doesNotMatch(JSON.stringify(result), /save/i);
  };
  assert.match((await ask('Use Soft Landing', 'first', null)).systemMessage, /could not check/);
  advance(4000);
  const low = await run(tool, 15, 'first');
  assert.match(low.systemMessage, /15% remaining/);
  assert.doesNotMatch(low.systemMessage, /save/i);
  assert.equal(low.hookSpecificOutput, undefined);
  advance(60000);
  checkPause(await run(tool, 3, 'first'));
  assert.deepEqual(readdirSync(env.PLUGIN_DATA).filter(name => name.startsWith('paused-')), []);

  assert.match((await run(prompt, 15, 'work')).hookSpecificOutput.additionalContext, /save progress/);
  assert.match((await run(tool, 3, 'work')).systemMessage, /save and pause/);
  await ask('Use Soft Landing', 'again', 15);
  checkPause(await run(tool, 3, 'again'));
  assert.match((await run(prompt, 85, 'resume')).hookSpecificOutput.additionalContext, /verify the last action/);
});

test('an invitation cannot silence real work with missing, different or reused turn IDs', async t => {
  const { run, ask } = fixture(t);
  await ask('Use Soft Landing.', null, 15);
  assert.match((await run(tool, 15, 'other')).systemMessage, /save progress/);
  await ask('Use Soft Landing.', 'same', 15);
  const unkeyed = JSON.stringify({ hook_event_name: tool, session_id: 'chat' });
  assert.match((await run(tool, 3, '', '', unkeyed)).systemMessage, /save and pause/);
  const child = JSON.stringify({ ...JSON.parse(payload(tool, 'same')), agent_id: 'child' });
  assert.match((await run(tool, 15, '', '', child)).systemMessage, /save progress/);
  assert.match((await run(prompt, 15, 'same')).systemMessage, /save progress/);
  assert.match((await run(tool, 3, 'same')).systemMessage, /save and pause/);
});

test('recovery keeps existing warnings and never guesses a save or a reset', async t => {
  const { run } = fixture(t);
  await run(tool, 3);
  const warning = await run(prompt, 14, 'low');
  assert.match(warning.hookSpecificOutput.additionalContext, /verify the last action[\s\S]*14% remaining.*save progress/);
  await run(tool, 5, 'low');
  const unknown = await run(prompt, null, 'unavailable');
  assert.match(unknown.systemMessage, /could not check/);
  assert.match(unknown.hookSpecificOutput.additionalContext, /save may be missing/);
  assert.equal((await run(prompt, null, 'another')).hookSpecificOutput, undefined);
  const child = JSON.stringify({ ...JSON.parse(payload(tool, 'child')), agent_id: 'child' });
  await run(tool, 3, '', '', child);
  assert.deepEqual(await run(prompt, 99, 'ok'), {});
});

test('child events sharing a turn ID cannot consume the foreground pause or its reminder', async t => {
  const { run, reads } = fixture(t);
  const child = JSON.stringify({ ...JSON.parse(payload(tool)), agent_id: 'private child' });
  assert.match((await run(tool, 1, '', '', child)).systemMessage, /pause/);
  assert.deepEqual(await run(tool, 1, '', '', child), {});
  assert.match((await run(tool, 1)).systemMessage, /pause/);
  assert.equal(reads(), 2);
  assert.match((await run(prompt, 88, 'two')).hookSpecificOutput.additionalContext, /verify the last action/);
  assert.deepEqual(await run(prompt, 88, 'three'), {});
});

test('an invalid threshold pair on the next admitted prompt preserves the recovery reminder', async t => {
  const { run, env, reads } = fixture(t);
  await run(tool, 1);
  env.SOFT_LANDING_THRESHOLDS = '10/20';
  const result = await run(prompt, 88, 'two');
  assert.match(result.systemMessage, /No pause applied/);
  assert.match(result.hookSpecificOutput.additionalContext, /verify the last action/);
  assert.equal(reads(), 1);
  delete env.SOFT_LANDING_THRESHOLDS;
  assert.deepEqual(await run(prompt, 88, 'three'), {});
});

test('a pause without a writable marker gives an explicit pickup prompt', async t => {
  const { run, env } = fixture(t);
  writeFileSync(env.PLUGIN_DATA, 'private');
  for (const raw of [payload(tool), payload(tool, '', ''), JSON.stringify({
    ...JSON.parse(payload(tool)), tool_response: Array(4200).fill('x'.repeat(1024)),
  })]) {
    const reply = await run(tool, 5, '', '', raw);
    assert.match(reply.systemMessage, /pause.*After the reset.*Use Soft Landing\. Check what already ran and continue\./);
    assert.match(reply.hookSpecificOutput.additionalContext, /Save now and end this turn/);
    assert.doesNotMatch(JSON.stringify(reply), /private/);
  }
  assert.equal(readFileSync(env.PLUGIN_DATA, 'utf8'), 'private');
  assert.deepEqual(await run(prompt, 99), {});
});

test('a damaged recovery marker never gets deleted or changes a quota decision', async t => {
  const { run, env } = fixture(t);
  await run(tool, 5);
  const name = readdirSync(env.PLUGIN_DATA).find(file => file.startsWith('paused-'));
  const privateFile = join(env.PLUGIN_DATA, name, 'notes');
  writeFileSync(privateFile, 'private');
  assert.match((await run(tool, 5, 'again')).systemMessage, /After the reset.*Check what already ran/);
  assert.deepEqual(await run(prompt, 98, 'two'), {});
  assert.equal((await run(prompt, 3, 'three')).decision, 'block');
  assert.equal(readFileSync(privateFile, 'utf8'), 'private');
});

test('one tool boundary after a warning can escalate without a repeat warning loop', async t => {
  const { run, reads, advance, env } = fixture(t);
  await run(prompt, 14);
  assert.deepEqual(await run(tool, 13), {});
  assert.equal(reads(), 2);
  advance(59999);
  assert.deepEqual(await run(tool, 5), {});
  assert.equal(reads(), 2);
  advance(1);
  const end = await run(tool, 5);
  assert.equal(end.hookSpecificOutput.hookEventName, tool);
  assert.match(end.hookSpecificOutput.additionalContext, /end this turn/);
  assert.equal(end.decision, undefined);
  assert.deepEqual(await run(tool, 5), {});
  assert.equal(reads(), 3);
  assert.match((await run(tool, 4, 'next')).systemMessage, /pause/);
  assert.match((await run(tool, 2, 'next', 'different')).systemMessage, /pause/);
  checkMarkers(env.PLUGIN_DATA, 2);
  const record = readFileSync(join(env.PLUGIN_DATA, 'recent-checks.json'), 'utf8');
  assert.doesNotMatch(record, /chat|private|different|next|(?:remaining|account|output|prompt)/);
  assert.doesNotMatch(JSON.stringify(end), /private/);
});

test('a healthy prompt throttles after-tool reads only for this turn', async t => {
  const { run, reads, advance } = fixture(t);
  assert.deepEqual(await run(prompt, 80), {});
  assert.deepEqual(await run(tool, 5), {});
  assert.equal(reads(), 1);
  advance(60001);
  assert.match((await run(tool, 5)).systemMessage, /pause/);
  assert.equal(reads(), 2);
  advance(-120000);
  assert.deepEqual(await run(tool, 70), {});
  assert.equal(reads(), 3);
});

test('a temporary outage retries quickly, then one warning survives repeated polls', async t => {
  const { run, reads, advance } = fixture(t);
  assert.match((await run(prompt, null)).systemMessage, /could not/);
  advance(1000);
  assert.deepEqual(await run(tool, 70), {});
  assert.equal(reads(), 1);
  advance(3000);
  assert.match((await run(tool, 15)).systemMessage, /15%/);
  advance(61000);
  assert.deepEqual(await run(tool, 12), {});
  assert.equal(reads(), 3);
  advance(61000);
  assert.match((await run(tool, 5)).systemMessage, /pause/);
});

test('a continuing outage backs off after one retry and cannot suppress a new prompt check', async t => {
  const { run, reads, advance } = fixture(t);
  assert.match((await run(prompt, null)).systemMessage, /could not/);
  for (let i = 0; i < 10; i++) {
    advance(4000);
    assert.deepEqual(await run(tool, null), {});
  }
  assert.equal(reads(), 2);
  advance(24000);
  assert.match((await run(tool, 4)).systemMessage, /pause/);
  assert.equal((await run(prompt, 4)).decision, 'block');
  assert.equal(reads(), 4);
});

test('unavailable readings do not rearm the same save request, but escalation and recovery still work', async t => {
  const { run, advance } = fixture(t);
  assert.match((await run(prompt, 15)).systemMessage, /save/);
  assert.match((await run(tool, null)).systemMessage, /could not/);
  const poll = remaining => { advance(60000); return run(tool, remaining); };
  assert.deepEqual(await poll(null), {});
  assert.deepEqual(await poll(17), {});
  assert.match((await poll(null)).systemMessage, /could not/);
  assert.match((await poll(5)).systemMessage, /pause/);
  assert.match((await poll(null)).systemMessage, /could not/);
  assert.deepEqual(await poll(4), {});
  assert.deepEqual(await poll(80), {});
  assert.match((await poll(14)).systemMessage, /save/);
});

test('damaged cache data stays intact while the next checks regain their normal cadence', async t => {
  const { run, reads, advance, env } = fixture(t);
  mkdirSync(env.PLUGIN_DATA);
  const broken = join(env.PLUGIN_DATA, 'recent-checks.json');
  writeFileSync(broken, 'not JSON');
  assert.match((await run(tool, 13)).systemMessage, /save/);
  for (let i = 0; i < 10; i++) {
    advance(4000);
    assert.deepEqual(await run(tool, 12), {});
  }
  assert.equal(reads(), 1);
  advance(20000);
  assert.match((await run(tool, 5)).systemMessage, /pause/);
  assert.equal((await run(prompt, 2)).decision, 'block');
  assert.equal(reads(), 3);
  assert.equal(readFileSync(broken, 'utf8'), 'not JSON');
});

test('only one of four concurrent tools asks to pause, without losing other chats', async t => {
  const { run, reads, env } = fixture(t);
  await Promise.all(['one', 'two', 'three'].map(id => run(prompt, id === 'one' ? 18 : 95, id)));
  const results = await Promise.all(Array.from({ length: 4 }, () => run(tool, 5)));
  assert.equal(results.filter(r => r.hookSpecificOutput).length, 1);
  assert.equal(reads(), 4);
  for (const id of ['one', 'two', 'three']) assert.deepEqual(await run(tool, 50, id), {});
  assert.equal(reads(), 4);
  checkMarkers(env.PLUGIN_DATA, 1);
});

test('a steer and a tool crossing the warning threshold together ask for one save in either order', async t => {
  for (const slow of [prompt, tool]) {
    const { run, delayRead, advance, reads } = fixture(t);
    await run(prompt, 30);
    advance(61000);
    const finish = await delayRead(slow);
    const first = await run(slow === prompt ? tool : prompt, 12);
    const last = await finish(11);
    assert.match(first.hookSpecificOutput.additionalContext, /Save at the next safe point/);
    assert.equal(last.hookSpecificOutput, undefined);
    if (slow === prompt) assert.match(last.systemMessage, /11% remaining/);
    assert.match((await run(tool, 3)).hookSpecificOutput.additionalContext, /Save now and end this turn/);
    assert.equal(reads(), 4);
  }
});

test('a slower healthy or unavailable prompt check cannot erase a warning or postpone a fresh tool check', async t => {
  for (const remaining of [80, null]) {
    const { run, delayRead, advance, reads } = fixture(t);
    await run(prompt, 30);
    advance(61000);
    const finish = await delayRead(prompt);
    assert.match((await run(tool, 12)).systemMessage, /Asking Codex to save/);
    assert.equal((await finish(remaining)).decision, undefined);
    assert.deepEqual(await run(tool, 11), {});
    assert.equal(reads(), 4);
    advance(60000);
    assert.match((await run(tool, 3)).hookSpecificOutput.additionalContext, /Save now and end this turn/);
  }
});

test('a held steer still forces a fresh tool check when the old turn has been evicted', async t => {
  for (const slow of [tool, prompt]) {
    const { run, delayRead, reads } = fixture(t);
    await run(prompt, 30);
    for (let i = 0; i < 16; i++) await run(prompt, 80, 'other-' + i);
    const finish = await delayRead(slow);
    const held = await run(prompt, 2);
    assert.match(held.reason, /If work began, check what ran/);
    await finish(80);
    const before = reads();
    const next = await run(tool, 2);
    assert.equal(reads(), before + 1);
    assert.match(next.hookSpecificOutput.additionalContext, /Save now and end this turn/);
  }
});

test('two blocked prompts alone cannot imply that the task started', async t => {
  const { run } = fixture(t);
  for (const remaining of [2, 1]) assert.match((await run(prompt, remaining)).reason, /If work began/);
  assert.deepEqual(await run(prompt, 80), {});
});

test('another held steer requires a fresh check even if a recheck was already pending', async t => {
  for (const slow of [tool, prompt]) {
    const { run, delayRead, reads } = fixture(t);
    await run(prompt, 30);
    assert.equal((await run(prompt, 3)).decision, 'block');
    const finish = await delayRead(slow);
    assert.equal((await run(prompt, 2)).decision, 'block');
    await finish(80);
    const next = await run(tool, 2);
    assert.equal(reads(), 5);
    assert.match(next.hookSpecificOutput.additionalContext, /Save now and end this turn/);
  }
});

test('a slower steer cannot replace a tool pause with a weaker save request', async t => {
  const { run, delayRead, advance, reads } = fixture(t);
  await run(prompt, 30);
  advance(61000);
  const finish = await delayRead(prompt);
  assert.match((await run(tool, 3)).hookSpecificOutput.additionalContext, /Save now and end this turn/);
  const late = await finish(12);
  assert.equal(late.decision, undefined);
  assert.match(late.systemMessage, /12% remaining/);
  assert.match(late.hookSpecificOutput.additionalContext, /verify the last action/);
  assert.doesNotMatch(late.hookSpecificOutput.additionalContext, /Save at the next safe point/);
  assert.deepEqual(await run(tool, 2), {});
  assert.equal(reads(), 4);
});

test('a setup tool warning cannot consume a pending task’s first save request', async t => {
  const { ask, run, delayRead, advance } = fixture(t);
  await ask('Use Soft Landing.', 'one', 30);
  advance(61000);
  const finish = await delayRead(prompt);
  assert.equal((await run(tool, 13)).hookSpecificOutput, undefined);
  assert.match((await finish(12)).hookSpecificOutput.additionalContext, /Save at the next safe point/);
  assert.match((await run(tool, 3)).hookSpecificOutput.additionalContext, /Save now and end this turn/);
});

test('a slower tool cannot erase a held steer or turn admitted work back into a setup check', async t => {
  for (const wasSetup of [false, true]) {
    const { ask, run, delayRead, reads } = fixture(t);
    await ask(wasSetup ? 'Use Soft Landing' : 'Review the draft', 'one', 13);
    const finish = await delayRead(tool);
    await run(prompt, wasSetup ? 12 : 3);
    const delayed = await finish(wasSetup ? 3 : 23);
    if (wasSetup) {
      assert.match(delayed.hookSpecificOutput.additionalContext, /Save now and end this turn/);
      assert.deepEqual(await run(tool, 2), {});
    } else {
      assert.deepEqual(delayed, {});
      assert.match((await run(tool, 2)).hookSpecificOutput.additionalContext, /Save now and end this turn/);
    }
    assert.equal(reads(), 4);
    assert.match((await run(prompt, 80, 'resume')).hookSpecificOutput.additionalContext, /verify the last action/);
  }
});

test('a stalled tool cannot block prompt reads or silence checks indefinitely', async t => {
  const { run, reads, env } = fixture(t);
  await run(prompt, 15);
  const [{ key }] = JSON.parse(readFileSync(join(env.PLUGIN_DATA, 'recent-checks.json')));
  const lock = join(env.PLUGIN_DATA, '.checking-' + key);
  mkdirSync(lock);
  assert.deepEqual(await run(tool, 1), {});
  assert.equal(reads(), 1);
  assert.equal((await run(prompt, 1)).decision, 'block');
  await run(prompt, 15);
  utimesSync(lock, 1, 1);
  assert.match((await run(tool, 1)).systemMessage, /pause/);
  checkMarkers(env.PLUGIN_DATA, 1);
});

test('a later weekly hold stays visible alongside the short reset, including on an account denial', async t => {
  const { run } = fixture(t);
  const two = { rateLimits: { limitId: 'private id',
    primary: { windowDurationMins: 300, usedPercent: 98, resetsAt: 4102444800 },
    secondary: { windowDurationMins: 10080, usedPercent: 97, resetsAt: 4102963200 },
  } };
  const expected = /5h · 2% remaining\. Resets 2100-01-01 00:00 UTC\.[\s\S]*7d · 3% remaining\. Resets 2100-01-07 00:00 UTC\./;
  const held = await run(prompt, two);
  assert.match(held.reason, expected);
  assert.equal(held.decision, 'block');
  assert.equal(held.systemMessage, undefined);
  const toolHold = await run(tool, two, 'second');
  assert.match(toolHold.systemMessage, expected);
  assert.equal(toolHold.hookSpecificOutput.additionalContext.match(/Save now/g).length, 1);
  const denied = await run(prompt, { ...two, ordinaryUsageAllowed: false }, 'third');
  assert.match(denied.reason, /usage blocked/);
  assert.match(denied.reason, expected);
  assert.doesNotMatch(JSON.stringify([held, toolHold, denied]), /private id|resume at|retry at/i);
  two.rateLimits.secondary.usedPercent = 89;
  assert.doesNotMatch((await run(prompt, two)).reason, /2100-01-07|7d/);
});

test('separate pools have anonymous labels and missing data does not hide a measured warning', async t => {
  const { run, ask, reads, env } = fixture(t);
  const other = 'private account/other bucket';
  const data = { rateLimitsByLimitId: {
    codex: { primary: { windowDurationMins: 300, usedPercent: 7 } },
    [other]: { primary: { windowDurationMins: 300, usedPercent: 97 } },
  } };
  assert.match((await run(prompt, data)).reason, /Other pool · 5h · 3% remaining/);
  data.rateLimitsByLimitId[other].primary.usedPercent = 85;
  data.rateLimitsByLimitId['private unreadable'] = {};
  const warning = await ask('Use Soft Landing', 'second', data);
  assert.match(warning.systemMessage, /Other pool · 5h · 15% remaining/);
  assert.match(warning.systemMessage, /Main pool · 5h · 93% remaining/);
  assert.match(warning.systemMessage, /incomplete/i);
  assert.equal(reads(), 2);
  assert.doesNotMatch(JSON.stringify(warning) + readFileSync(join(env.PLUGIN_DATA, 'recent-checks.json')), /private|bucket/);
});

test('anonymous labels remain consistent when a response reorders the same pools', async t => {
  const { run, ask } = fixture(t);
  const a = ['private/a', { primary: { usedPercent: 99 } }];
  const b = ['private/b', { individualLimit: { remainingPercent: 4 } }];
  for (const entries of [[b, a], [a, b]]) {
    const held = await run(prompt, { rateLimitsByLimitId: Object.fromEntries(entries) });
    assert.match(held.reason, /Pool 1 · Primary · 1% remaining/);
    assert.match(held.reason, /Pool 2 · Individual allowance · 4% remaining/);
    assert.doesNotMatch(held.reason, /private/);
  }
  const ok = await ask('Use Soft Landing', 'all', { rateLimits: {
    primary: { usedPercent: 9 }, secondary: { usedPercent: 18 }, individualLimit: { remainingPercent: 41 },
  } });
  assert.match(ok.systemMessage, /1 more quota window\./);
});

test('extra fields cannot break anonymous labels or turn a hold into a hook failure', async t => {
  const { run } = fixture(t);
  const data = { rateLimits: {
    primary: { usedPercent: 99, invalid: true, severity: null },
    secondary: { usedPercent: 12, key: { name: 'sensitive' }, windowDurationMins: 'private' },
  } };
  const hold = await run(prompt, data);
  assert.match(hold.reason, /1% remaining/);
  assert.equal(hold.decision, 'block');
  const denied = await run(prompt, { ...data, ordinaryUsageAllowed: false });
  assert.equal(denied.decision, 'block');
  assert.match(denied.reason, /usage blocked/);
  assert.doesNotMatch(JSON.stringify([hold, denied]), /sensitive|private/);
});

test('many simultaneous holds keep the latest reported reset and never imply all reset times are known', async t => {
  const { run } = fixture(t);
  const pools = Array.from({ length: 60 }, (_, i) => [
    'private/' + i, { primary: { windowDurationMins: 300, usedPercent: i ? 97 : 99,
      resetsAt: i === 1 ? undefined : 4102444800 + i * 86400 } },
  ]);
  const result = await run(prompt, { rateLimitsByLimitId: Object.fromEntries(pools) });
  assert.equal(result.decision, 'block');
  assert.match(result.reason, /1% remaining/);
  assert.match(result.reason, /2100-03-01 00:00 UTC/);
  assert.match(result.reason, /58 more/);
  assert.match(result.reason, /reset time.*unknown/i);
  assert.doesNotMatch(result.reason, /private|resume at|retry at/i);
  assert.ok(result.reason.length < 640);
});

test('the most depleted critical window wins even when other data is missing', async t => {
  const { run } = fixture(t);
  const windows = (p, s) => ({ rateLimitsByLimitId: { missing: {}, sensitive: {
    primary: { usedPercent: p, windowDurationMins: 300 },
    secondary: { usedPercent: s, windowDurationMins: 10080, resetsAt: 4102444800 },
  } } });
  const result = await run(prompt, windows(90, 99));
  assert.equal(result.decision, 'block');
  assert.match(result.reason, /7d · 1% remaining.*2100-01-01 00:00 UTC/);
  assert.doesNotMatch(result.reason, /sensitive/);
  assert.equal(result.systemMessage, undefined);
  assert.equal(JSON.stringify(result).match(/1% remaining/g).length, 1);
  assert.match((await run(prompt, windows(80, 91))).systemMessage, /7d · 9%/);
  assert.match((await run(prompt, windows(85, 82))).systemMessage, /5h · 15%/);
  assert.equal((await run(prompt, { rateLimits: { spendControlReached: true } })).decision, 'block');
});

test('a denial or critical reading before a failed RPC still blocks a prompt and asks active work to stop', async t => {
  const { env } = fixture(t);
  for (const [params, hold] of [
    [{ ordinaryUsageAllowed: false }, true],
    [{ rateLimits: { spendControlReached: true } }, true],
    [{ rateLimits: { primary: { usedPercent: 100 } } }, true],
    [{ rateLimits: { secondary: { usedPercent: 95 } } }, true],
    [{ rateLimits: { primary: { usedPercent: 25 } } }, false],
    [{}, false],
  ]) {
    const rpc = Object.assign(new EventEmitter(), {
      async initialize() { return {}; },
      async request() {
        this.emit('notification', { method: 'account/rateLimits/updated', params });
        throw new Error('private failure');
      },
      close() { this.closed = true; },
    });
    for (const event of [prompt, tool]) {
      const input = Readable.from([Buffer.from(payload(event, ''))]);
      const result = await quotaHook(event, { env, input, check: config => checkProfile(config, rpc) });
      if (!hold) assert.match(result.systemMessage, /could not check/);
      else if (event === prompt) assert.equal(result.decision, 'block');
      else assert.match(result.hookSpecificOutput.additionalContext, /end this turn/);
      assert.doesNotMatch(JSON.stringify(result), /private/);
      assert.equal(rpc.closed, true);
      assert.equal(rpc.listenerCount('notification'), 0);
    }
  }
});

test('a known denial holds a prompt, missing readings and broken input give private warnings', async t => {
  const { run } = fixture(t);
  assert.equal((await run(prompt, { ordinaryUsageAllowed: false })).decision, 'block');
  for (const result of [await run(prompt, null), await run(prompt, {}), await run(prompt, 3, '', '', 'private {'),
    await run(prompt, 3, '', '', payload(tool))]) {
    assert.match(result.systemMessage, /could not check/);
    assert.deepEqual(Object.keys(result), ['systemMessage']);
    assert.doesNotMatch(result.systemMessage, /private/);
  }
});

test('honor custom thresholds, fractional boundaries and an independent weekly window', async t => {
  const { run, env, home } = fixture(t);
  writeFileSync(join(home, 'soft-landing.json'), '{"warningRemaining":30,"handoffRemaining":15}');
  assert.equal((await run(prompt, 15)).decision, 'block');
  env.SOFT_LANDING_THRESHOLDS = '20/10.2';
  assert.equal((await run(prompt, 15)).decision, undefined);
  const data = { rateLimits: { limitId: 'private', primary: { usedPercent: 12 }, secondary: { usedPercent: 89.8 } } };
  assert.equal((await run(prompt, data)).decision, 'block');
  env.SOFT_LANDING_THRESHOLDS = 'private';
  assert.match((await run(prompt, 1)).systemMessage, /thresholds/);
  delete env.SOFT_LANDING_THRESHOLDS;
  writeFileSync(join(home, 'soft-landing.json'), '{"model":"private"}');
  const error = await run(prompt, 1);
  assert.match(error.systemMessage, /thresholds/);
  assert.doesNotMatch(JSON.stringify(error), /private/);
});

test('a missing cache identity, broken cache or large result cannot grant a prompt', async t => {
  const { run, env } = fixture(t);
  mkdirSync(env.PLUGIN_DATA);
  const path = join(env.PLUGIN_DATA, 'recent-checks.json');
  writeFileSync(path, 'private broken content');
  assert.equal((await run(prompt, 2)).decision, 'block');
  assert.equal((await run(prompt, 2, '', '')).decision, 'block');
  assert.match((await run(tool, 3, '', '', 'x'.repeat(4 * 1024 * 1024 + 1))).systemMessage, /pause/);
  assert.equal(readFileSync(path, 'utf8'), 'private broken content');
});

for (const hook of [true, false]) {
  test(`${hook ? 'the Codex hook' : 'limits --plugin'} checks the implicit profile before reading quota`, t => {
    const { home, env } = fixture(t);
    const profile = join(home, '.codex');
    const other = join(home, 'other profile');
    mkdirSync(profile);
    mkdirSync(other);
    writeFileSync(join(profile, 'soft-landing.json'), '{"onMentionOnly":true}');
    // This fixture sends a denial before reporting its home. Only the matching
    // profile may supply that denial or receive the subsequent quota request.
    const server = new URL('./fixtures/task-server.js', import.meta.url);
    writeFileSync(join(home, 'app-server'), 'import(' + JSON.stringify(server.href) + ');\n');
    const log = join(home, 'requests');
    const args = hook ? [fileURLToPath(new URL('../skills/codex/run.cjs', import.meta.url)), prompt]
      : [fileURLToPath(new URL('../skills/soft-landing/app/src/cli.js', import.meta.url)), 'limits', '--plugin'];
    for (const actual of [profile, other]) {
      writeFileSync(log, '');
      const result = spawnSync(process.execPath, args, {
        cwd: home, windowsHide: true, timeout: 10000, encoding: 'utf8',
        input: JSON.stringify({ ...JSON.parse(payload(prompt)), prompt: 'Use Soft Landing' }),
        env: {
          HOME: home, USERPROFILE: home, PLUGIN_DATA: env.PLUGIN_DATA, SystemRoot: process.env.SystemRoot || '',
          CODEX_BIN: process.execPath, TEST_QUOTA_LOG: log, TEST_SERVER_HOME: actual,
        },
      });
      assert.ifError(result.error);
      const same = actual === profile;
      assert.equal(readFileSync(log, 'utf8'), same ? 'initialize\ninitialized\naccount/rateLimits/read\n' : 'initialize\n');
      assert.equal(result.status, hook ? 0 : same ? 2 : 1, result.stderr);
      if (hook) assert.equal(JSON.parse(result.stdout).decision, same ? 'block' : undefined);
      assert.match(result.stdout + result.stderr, same ? /usage blocked|Hold the prompt/ : /could not check/i);
    }
  });
}

test('the CLI hook and installer never require Codex in a managed or disabled process', t => {
  const { env } = fixture(t);
  const file = fileURLToPath(new URL('../skills/codex/run.cjs', import.meta.url));
  for (const flags of [{ SOFT_LANDING_INTERNAL: '1' }, { SOFT_LANDING_CODEX: 'off' }]) {
    const result = spawnSync(process.execPath, [file, prompt], {
      env: { ...env, ...flags, CODEX_BIN: 'absent', SystemRoot: process.env.SystemRoot || '' },
      input: payload(prompt), encoding: 'utf8', windowsHide: true, timeout: 5000,
    });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stderr, '');
    assert.deepEqual(JSON.parse(result.stdout), {});
  }
  assert.deepEqual(readdirSync(env.CODEX_HOME), []);
});

test('native shell commands work with spaces, Unicode and punctuation in a plugin path', t => {
  const { env, home } = fixture(t);
  const root = join(home, "Alex's $work & 東京 #1");
  cpSync(new URL('../skills/', import.meta.url), root, { recursive: true });
  const { hooks } = JSON.parse(readFileSync(join(root, 'codex/hooks.json')));
  const windows = process.platform === 'win32';
  const system = windows ? join(process.env.SystemRoot, 'System32') : '/usr/bin';
  // Keep the manifest commands intact. A shell timeout alone cannot tell us
  // whether Node reached the hook or had already exited when the shell stalled.
  writeFileSync(join(home, 'timing.cjs'), `
    const mark = phase => require('node:fs').appendFileSync(process.env.TIMING_FILE,
      ', ' + phase + ' +' + (Date.now() - Number(process.env.START_MS)) + ' ms');
    mark('Node preload');
    process.on('exit', () => mark('Node exit'));
  `);
  const runtime = {
    NODE_OPTIONS: '--require=./timing.cjs',
    ...env, PLUGIN_ROOT: root, CODEX_BIN: 'absent', PATH: dirname(process.execPath) + delimiter + system,
    SystemRoot: process.env.SystemRoot || '', PATHEXT: '.EXE', TEMP: home, TMP: home,
  };
  writeFileSync(join(home, 'soft-landing.json'), '{"onMentionOnly":true}');
  for (const event of [prompt, tool]) {
    const [{ command, commandWindows }] = hooks[event][0].hooks;
    const cases = windows ? [
      [join(system, 'WindowsPowerShell/v1.0/powershell.exe'), ['-NoProfile', '-NonInteractive', '-Command', commandWindows]],
      [join(system, 'cmd.exe'), ['/d', '/c', commandWindows]],
    ] : [['/bin/sh', ['-c', command]], ['/bin/sh', ['-c', commandWindows]]];
    for (const [index, [shell, args]] of cases.entries()) {
      const timing = join(home, event + '-' + index + '.log');
      writeFileSync(timing, '');
      const start = Date.now();
      const result = spawnSync(shell, args, {
        cwd: home, env: { ...runtime, TIMING_FILE: timing, START_MS: String(start) },
        input: payload(event), encoding: 'utf8', windowsHide: true,
        windowsVerbatimArguments: shell.endsWith('cmd.exe'), timeout: 10000,
      });
      const variant = args.at(-1) === commandWindows ? 'commandWindows' : 'command';
      const outcome = result.error?.code ?? result.signal ?? 'exit ' + result.status;
      t.diagnostic(`${event} ${basename(shell)} ${variant}: ${outcome} in ${Date.now() - start} ms` +
        (readFileSync(timing, 'utf8') || ', no Node preload recorded'));
      assert.ifError(result.error);
      assert.equal(result.status, 0, result.stderr);
      assert.equal(result.stderr, '');
      assert.deepEqual(JSON.parse(result.stdout), {});
    }
  }
});

test('the native quota read omits reset details and preserves an overlapping critical update', async () => {
  const rpc = Object.assign(new EventEmitter(), {
    async initialize() { return {}; },
    async request(method, params) {
      assert.equal(method, 'account/rateLimits/read');
      assert.deepEqual(params, { excludeResetCreditDetails: true });
      const snapshot = usedPercent => ({ rateLimits: { limitId: 'codex', primary: { usedPercent } } });
      this.emit('notification', { method: 'account/rateLimits/updated', params: snapshot(95) });
      return snapshot(89);
    },
  });
  const result = await readQuotaOnce(rpc, new LimitMonitor(defaults), { excludeResetCreditDetails: true });
  assert.equal(result.canStart, false);
  assert.equal(result.windows[0].remaining, 5);
  assert.equal(rpc.listenerCount('notification'), 0);
});

test('a missing quota module reports an incomplete plugin without blocking or leaking paths', t => {
  const { home, env } = fixture(t);
  const root = join(home, 'private-plugin');
  cpSync(new URL('../skills/', import.meta.url), root, { recursive: true });
  rmSync(join(root, 'codex/quota.mjs'));
  for (const event of [prompt, tool]) {
    const result = spawnSync(process.execPath, [join(root, 'codex/run.cjs'), event], {
      env: { ...env, PLUGIN_ROOT: root, CODEX_BIN: 'absent', SystemRoot: process.env.SystemRoot || '' },
      input: payload(event), encoding: 'utf8', windowsHide: true, timeout: 5000,
    });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stderr, '');
    const output = JSON.parse(result.stdout);
    assert.deepEqual(Object.keys(output), ['systemMessage']);
    assert.match(output.systemMessage, /plugin files.*reinstall.*No automatic pause/i);
    assert.doesNotMatch(result.stdout, /private|ERR_MODULE_NOT_FOUND/);
  }
});

test('default checks use each Codex duration in either slot', async t => {
  const { run } = fixture(t);
  for (const [slot, windowDurationMins, warn, pause] of [['primary', 300, 85, 95], ['secondary', 10080, 90, 97]]) {
    for (const usedPercent of [warn - 0.01, warn, pause - 0.01, pause, 100]) {
      const result = await run(prompt, { rateLimits: { [slot]: { usedPercent, windowDurationMins } } }, slot + usedPercent);
      if (usedPercent < warn) assert.deepEqual(result, {});
      else if (usedPercent < pause) assert.match(result.hookSpecificOutput.additionalContext, /save/i);
      else assert.equal(result.decision, 'block');
    }
  }
});

test('early tool checks request a pause but a new prompt still checks admission', async t => {
  for (const [policy, start, warning, pause] of [
    [null, 25, 15, 5],
    ['15/5', 25, 15, 5],
    ['30/15', 35, 30, 15],
  ]) {
    const { run, reads, advance, env } = fixture(t);
    if (policy) env.SOFT_LANDING_THRESHOLDS = policy;
    assert.deepEqual(await run(prompt, start), {});
    advance(1000);
    assert.match((await run(tool, warning)).systemMessage, /Asking Codex to save progress/);
    advance(1000);
    const request = await run(tool, pause);
    assert.match(request.hookSpecificOutput.additionalContext, /Save now and end this turn/);
    assert.equal(request.decision, undefined);
    assert.deepEqual(await run(tool, pause), {});
    assert.equal(reads(), 3);
    const rows = JSON.parse(readFileSync(join(env.PLUGIN_DATA, 'recent-checks.json')));
    assert.equal(rows[0].level, 'pause');

    // The same turn can receive another prompt while tool checks are throttled.
    const held = await run(prompt, pause);
    assert.equal(reads(), 4);
    assert.equal(held.decision, 'block');
    assert.equal(held.hookSpecificOutput, undefined);
  }
});

test('the early poll is bounded and uses each window’s effective warning', async t => {
  const days = Object.fromEntries('mon tue wed thu fri sat sun'.split(' ').map(day =>
    [day, { warningRemaining: 35, handoffRemaining: 10 }]));
  for (const [short, week, expected] of [[40, 24, 2], [80, 20, 2], [41, 21, 1]]) {
    const { run, reads, home } = fixture(t);
    writeFileSync(join(home, 'soft-landing.json'), JSON.stringify({
      warningRemaining: 15, weekdayThresholds: { timeZone: 'UTC', days },
    }));
    const sample = { rateLimits: { limitId: 'profile',
      primary: { windowDurationMins: 300, usedPercent: 100 - short },
      secondary: { windowDurationMins: 10080, usedPercent: 100 - week },
    } };
    assert.deepEqual(await run(prompt, sample), {});
    for (let i = 0; i < 5; i++) assert.deepEqual(await run(tool, sample), {});
    assert.equal(reads(), expected);
  }
});

test('near-warning checks skip setup and coalesce concurrent tools without repeating alerts', async t => {
  const { run, ask, reads, delayRead } = fixture(t);
  await ask('Use Soft Landing.', 'setup', 24);
  assert.deepEqual(await run(tool, 18, 'setup'), {});
  assert.equal(reads(), 1);
  await run(prompt, 24);
  const finish = await delayRead(tool);
  assert.deepEqual(await run(tool, 18), {});
  assert.match((await finish(13)).systemMessage, /save progress/);
  assert.deepEqual(await run(tool, 17), {});
  assert.deepEqual(await run(tool, 16), {});
  assert.equal(reads(), 4);
});

test('an early healthy or failed poll leaves the original minute boundary intact', async t => {
  for (const sample of [24, null]) {
    const { run, reads, advance } = fixture(t);
    await run(prompt, 25);
    advance(45000);
    const result = await run(tool, sample);
    if (sample === null) assert.match(result.systemMessage, /could not check/);
    else assert.deepEqual(result, {});
    advance(14999);
    assert.deepEqual(await run(tool, 4), {});
    assert.equal(reads(), 2);
    advance(1);
    assert.match((await run(tool, 4)).systemMessage, /save and pause/);
  }
});

test('Codex admits a weekly-only 4% reading but holds a concurrent 5h window at 5%', async t => {
  const { ask, env } = fixture(t);
  const week = { usedPercent: 96, windowDurationMins: 10080 };
  const short = { usedPercent: 95, windowDurationMins: 300 };
  const check = (primary, secondary) => ask('Use Soft Landing.', 'check', { rateLimits: { primary, secondary } });
  const weekly = await check(week);
  assert.equal(weekly.decision, undefined);
  assert.match(weekly.systemMessage, /7d.*4% remaining[\s\S]*10%.*3%/);
  assert.doesNotMatch(weekly.systemMessage, /5h/);
  for (const [a, b] of [[short, week], [week, short]]) {
    const held = await check(a, b);
    assert.equal(held.decision, 'block');
    assert.match(held.reason, /5h/);
    assert.doesNotMatch(held.reason, /Also held/);
  }
  env.SOFT_LANDING_THRESHOLDS = '20/5';
  assert.equal((await check(week)).decision, 'block');
});

test('the 25% early observation band is specific to real five-hour windows', async t => {
  for (const [minutes, remaining, expected] of [[300, 25, 2], [300, 25.01, 1], [10080, 25, 1], [10080, 15, 2]]) {
    const { run, reads } = fixture(t);
    const sample = { rateLimits: { primary: { windowDurationMins: minutes, usedPercent: 100 - remaining } } };
    assert.deepEqual(await run(prompt, sample), {});
    for (let i = 0; i < 3; i++) assert.deepEqual(await run(tool, sample), {});
    assert.equal(reads(), expected);
  }
});

test('an early five-hour sample in the former warning band keeps one escalation check without warning', async t => {
  for (const [sample, expected] of [[18, 3], [20, 3], [20.01, 2]]) {
    const { run, reads } = fixture(t);
    assert.deepEqual(await run(prompt, 24), {});
    assert.deepEqual(await run(tool, sample), {});
    const last = await run(tool, 4);
    assert.equal(Boolean(last.hookSpecificOutput), expected === 3);
    assert.equal(reads(), expected);
  }
  const { run, reads } = fixture(t);
  await run(prompt, 24);
  for (let i = 0; i < 6; i++) assert.deepEqual(await run(tool, 18), {});
  assert.equal(reads(), 3);
});
