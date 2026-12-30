import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { register } from '../skills/claude/register.js';

const now = Date.parse('2026-12-26T14:00:00Z');
const iso = ms => new Date(now + ms).toISOString();
const window = (percentUsed, kind = 'five_hour', resetsAt = iso(100000)) => ({ kind, percentUsed, resetsAt });
const prompt = 'UserPromptSubmit', batch = 'PostToolBatch';

// The host API deliberately exposes no shell, disk or credentials here.
async function fixture(options, ui, classicOnly = false) {
  const handlers = {}, commands = [];
  let session = 'one', usage = [], reads = 0;
  const host = {
    ui,
    session: {
      id: async () => session,
      async usage() {
        reads++;
        if (usage instanceof Error) throw usage;
        return { rateLimits: usage };
      },
    },
    clock: { now: async () => now },
    command: { register: async entry => commands.push(entry.name) },
  };
  register((name, ...args) => {
    if (name === 'prompt.submit' && classicOnly) throw new Error('Unsupported event');
    if (name === 'command.run') assert.deepEqual(args[0], { command: 'soft-landing-quota' });
    handlers[name] = args.at(-1);
  }, options);
  await handlers['session.start'](host, {}, async () => ({}));
  assert.deepEqual(commands, ['soft-landing-quota']);
  return {
    switchTo(value) { session = value; },
    usage(...values) { usage = values.length === 1 && values[0] instanceof Error ? values[0] : values; },
    reads: () => reads,
    async command(args = '', kind = 'composer') {
      return (await handlers['command.run'](host, { args, origin: { kind } })).text;
    },
    submit(kind, next, extra = {}) {
      return handlers['prompt.submit'](host, { origin: { kind }, ...extra }, next);
    },
    async event(name, previous = {}, extra = {}) {
      const input = { hook_event_name: name, session_id: session, prompt: 'private message', ...extra };
      let calls = 0;
      const result = await handlers['classic.' + name](host, input, async data => {
        calls++;
        assert.strictEqual(data, input);
        return Object.freeze(previous);
      });
      assert.equal(calls, 1);
      assert.doesNotMatch(JSON.stringify(result), /private message|sensitive diagnostics/);
      return result;
    },
  };
}

test('the two marketplaces install one skill with separate native hooks', () => {
  const json = file => JSON.parse(readFileSync(new URL('../' + file, import.meta.url)));
  const version = json('package.json').version;
  const claude = json('skills/.claude-plugin/plugin.json');
  const codex = json('skills/.codex-plugin/plugin.json');
  assert.equal(claude.version, version);
  assert.equal(claude.userConfig.warning_remaining.default, undefined);
  assert.equal(claude.userConfig.pause_remaining.default, undefined);
  const optIn = claude.userConfig.on_mention_only;
  assert.equal(optIn.type, 'boolean');
  assert.equal(optIn.title, 'Only when I ask');
  assert.equal(optIn.default, false);
  assert.equal(codex.version, version);
  assert.deepEqual(claude.skills, [codex.skills]);
  assert.equal(json('.claude-plugin/marketplace.json').plugins[0].source, './skills');
  assert.equal(json('.agents/plugins/marketplace.json').plugins[0].source.path, './skills');
  assert.deepEqual(json('skills/' + claude.hooks), { modules: ['./register.js'] });
  assert.deepEqual(Object.keys(json('skills/' + codex.hooks).hooks).sort(), ['PostToolUse', prompt]);
});

test('Claude warns once per turn across changing limits and still checks for a pause', async () => {
  const f = await fixture();
  f.usage(window(85));
  const result = await f.event(prompt, { additionalContext: ['earlier hook'], sessionTitle: 'Draft' });
  assert.equal(result.sessionTitle, 'Draft');
  assert.equal(result.additionalContext[0], 'earlier hook');
  assert.match(result.additionalContext[1], /15% remaining.*writes.*soft-landing:soft-landing.*save.*Skip unchanged/);
  for (const reading of [window(86, 'five_hour', iso(200000)), window(91, 'seven_day'), window(2), window(85)]) {
    f.usage(reading);
    assert.deepEqual(await f.event(batch), {});
  }
  f.usage(window(95), window(99, 'seven_day'));
  const stop = await f.event(batch);
  assert.equal(stop.preventContinuation, true);
  assert.match(stop.stopReason, /7d · 1% remaining.*save may be missing/);
  const hold = await f.event(prompt);
  assert.match(hold.block, /7d · 1% remaining.*saved nothing.*\/usage.*submit.*again.*this chat/);
  for (const text of [stop.stopReason, hold.block]) {
    assert.match(text, /Open saved notes in this project\n\.soft-landing\/runs\/<ID>\/notes\.txt\n.*status --pick.*setup/);
  }
  assert.equal(hold.suppressOriginalPrompt, true);
  assert.equal(hold.additionalContext, undefined);
});

const allChats = 'All chats by default. Checks on for this chat. ';
const automatic = allChats + 'Warn/pause: 5h 15%/5%, 7d 10%/3%, spend estimate 20%/5%. ';

test('a prompt, batch and quota command show the weekly hold beyond the five-hour reset', async () => {
  const f = await fixture();
  const hour = 3600000;
  f.usage(window(98, 'five_hour', iso(hour)), window(97, 'seven_day', iso(140 * hour)));
  const reading = 'Last reported 5h · 2% remaining. Resets 2026-12-26 15:00 UTC. ' +
    'Also waiting on 7d (resets 2027-01-01 10:00 UTC).';
  assert.equal(await f.command(), automatic + reading);
  assert.ok((await f.event(prompt)).block.includes(reading));
  assert.ok((await f.event(batch)).stopReason.includes(reading));
  assert.equal(f.reads(), 3);
});

test('additional holds use the session threshold and the latest valid held reset per kind', async () => {
  const f = await fixture();
  const day = 86400000;
  const weekly = window(89.8, 'seven_day', iso(day));
  f.usage(window(98, 'five_hour', iso(3600000)), window(110, 'spend_limit', iso(30 * day)), weekly,
    { ...window(89.8, 'seven_day', iso(3 * day)), label: 'sensitive diagnostics' }, weekly,
    window(89.799, 'seven_day', iso(5 * day)), window(100, 'seven_day', iso(9 * day)));
  const primary = 'Last reported spend estimate · 0% remaining. Resets 2027-01-25 14:00 UTC. ';
  assert.equal(await f.command(), automatic + primary +
    'Also waiting on 5h (resets 2026-12-26 15:00 UTC).');
  const reading = primary + 'Also waiting on 7d (resets 2026-12-29 14:00 UTC) ' +
    'and 5h (resets 2026-12-26 15:00 UTC).';
  assert.equal(await f.command('25.1/10.2'), allChats + 'Warn at 25.1% · Pause at 10.2%. ' + reading);
  assert.ok((await f.event(prompt)).block.includes(reading));
  assert.ok((await f.event(batch)).stopReason.includes(reading));
});

test('a different reset on a duplicate held kind cannot make an earlier reset look sufficient', async () => {
  const f = await fixture();
  for (const group of [
    [window(97, 'five_hour', iso(3600000)), window(95, 'five_hour', iso(7200000))],
    [window(95, 'five_hour', iso(7200000)), window(97, 'five_hour', iso(3600000))],
  ]) {
    f.usage(...group);
    const output = await f.command();
    assert.match(output, /3% remaining.*15:00 UTC.*16:00 UTC/);
    assert.ok((await f.event(prompt)).block.includes('16:00 UTC'));
  }
});

test('one distinct hold keeps its original copy despite duplicate, warning or invalid readings', async () => {
  const f = await fixture({ warning_remaining: 20, pause_remaining: 5 });
  const low = window(95, 'five_hour', iso(3600000));
  f.usage(low);
  const status = await f.command();
  assert.equal(status, allChats + 'Warn at 20% · Pause at 5%. Last reported 5h · 5% remaining. Resets 2026-12-26 15:00 UTC.');
  const held = await f.event(prompt);
  const stopped = await f.event(batch);
  f.usage(low, low, window(94.999, 'seven_day', iso(86400000)), window(100, 'spend_limit', iso(0)),
    window(100, 'sensitive diagnostics'), window(101, 'seven_day'));
  assert.equal(await f.command(), status);
  assert.deepEqual(await f.event(prompt), held);
  assert.deepEqual(await f.event(batch), stopped);
});

test('a stopped batch prompts one recovery check after a hold, even when the reading expired', async () => {
  const f = await fixture();
  f.usage(window(96));
  assert.equal((await f.event(batch)).preventContinuation, true);
  assert.ok((await f.event(prompt)).block);
  f.usage(window(94, 'five_hour', iso(-1)));
  assert.deepEqual(await f.event(prompt, { block: 'Earlier decision' }), { block: 'Earlier decision' });
  assert.deepEqual(await f.event(prompt, {}, { agent_id: 'child' }), {});
  const previous = { sessionTitle: 'Draft', additionalContext: ['earlier hook'] };
  const next = await f.event(prompt, previous, { prompt: 'Continue.' });
  assert.equal(next.sessionTitle, 'Draft');
  assert.equal(next.additionalContext[0], 'earlier hook');
  assert.match(next.additionalContext[1], /Only if the user.*verify the last action.*save may be missing/);
  assert.doesNotMatch(next.additionalContext[1], /reset|Continue\./);
  assert.deepEqual(await f.event(prompt), {});
});

test('repeating the invitation alone leaves the pause reminder for the next task', async () => {
  const f = await fixture({ on_mention_only: true });
  f.usage(window(14));
  await f.event(prompt, {}, { prompt: 'Use Soft Landing. Check the draft.' });
  f.usage(window(97));
  assert.equal((await f.event(batch)).preventContinuation, true);
  assert.ok((await f.event(prompt, {}, { prompt: 'Use Soft Landing' })).block);
  f.usage(window(14));
  for (const text of ['Use Soft Landing', '  USE soft landing. \n']) {
    assert.deepEqual(await f.event(prompt, {}, { prompt: text }), {});
  }
  const next = await f.event(prompt, {}, { prompt: 'Continue.' });
  assert.match(next.additionalContext[0], /verify the last action/);
  assert.deepEqual(await f.event(prompt), {});
});

test('session changes, opt-out and a held prompt alone leave no recovery request', async () => {
  const f = await fixture();
  f.usage(window(96));
  assert.ok((await f.event(prompt)).block);
  f.usage(window(1));
  assert.deepEqual(await f.event(prompt), {});
  for (const change of ['off', 'session']) {
    f.usage(window(96));
    assert.equal((await f.event(batch)).preventContinuation, true);
    if (change === 'off') {
      await f.command('off');
      await f.command('on');
    } else f.switchTo('new');
    f.usage(window(1));
    assert.deepEqual(await f.event(prompt), {});
  }
});

test('recovery and a new warning both reach the agent without repeating either after a batch', async () => {
  const f = await fixture();
  f.usage(window(96));
  await f.event(batch);
  f.usage(window(86));
  const { additionalContext } = await f.event(prompt);
  assert.equal(additionalContext.length, 2);
  assert.match(additionalContext[0], /verify the last action/);
  assert.match(additionalContext[1], /14% remaining.*save progress/);
  assert.deepEqual(await f.event(batch), {});
});

test('a later turn can request a save in the same weekly window even if the first was read-only', async () => {
  const f = await fixture();
  const low = window(92, 'seven_day');
  f.usage(low);
  const first = await f.event(prompt, {}, { prompt: 'Read only' });
  assert.match(first.additionalContext[0], /8% remaining/);
  assert.deepEqual(await f.event(prompt, {}, { agent_id: 'child' }), {});
  assert.deepEqual(await f.event(batch), {});
  assert.deepEqual(await f.event(prompt), first);
  f.usage();
  assert.deepEqual(await f.event(prompt), {});
  f.usage(low);
  assert.deepEqual(await f.event(batch), first);
  assert.deepEqual(await f.event(batch), {});
});

test('only a new turn or a real restart of checks reopens a warning', async () => {
  const f = await fixture();
  f.usage(window(85));
  const first = await f.event(prompt);
  assert.ok(first.additionalContext);
  await f.command();
  await f.command('on');
  await f.command('30/12');
  assert.deepEqual(await f.event(batch), {});
  await f.command('off');
  assert.deepEqual(await f.event(batch), {});
  await f.command('on');
  assert.deepEqual(await f.event(batch), first);
  assert.deepEqual(await f.event(batch), {});
  f.switchTo('fresh');
  assert.deepEqual(await f.event(batch), first);
});

test('Claude only acts on supported numbers with a plausible future reset', async () => {
  const f = await fixture();
  for (const bad of [null, window('91'), window(101), window(Infinity), window(-5), window(100, 'other'),
    window(100, 'five_hour', null), window(100, 'five_hour', iso(-1)), window(100, 'five_hour', iso(0)),
    window(100, 'seven_day', iso(9 * 86400000)), new Error('sensitive diagnostics')]) {
    f.usage(bad);
    assert.deepEqual(await f.event(prompt), {});
    assert.deepEqual(await f.event(batch), {});
    assert.match(await f.command(), /unavailable.*No automatic pause/);
  }
  f.usage(window(110, 'spend_limit'));
  assert.match((await f.event(prompt)).block, /spend estimate · 0%/);
  f.usage(window(94, 'unknown'), window(95));
  assert.match((await f.event(prompt)).block, /5h · 5%/);
});

test('Claude reports the same side of each threshold as its decision', async () => {
  const f = await fixture({ pause_remaining: 10 });
  for (const [used, left, expected] of [
    [79.96, '20.04', 'allow'], [80.04, '19.96', 'warn'],
    [89.96, '10.04', 'warn'], [90.04, '9.96', 'hold'],
    [89.8, '10.2', 'warn'], [89.9999999999, '>10', 'warn'], [90.001, '<10', 'hold'],
  ]) {
    f.usage(window(used));
    const reading = ' · ' + left + '% remaining.';
    assert.ok((await f.command()).includes(reading));
    const result = await f.event(prompt);
    if (expected === 'allow') assert.deepEqual(result, {});
    if (expected === 'warn') assert.ok(result.additionalContext[0].includes(reading));
    if (expected === 'hold') assert.ok(result.block.includes(reading));
  }
  await f.command('100/0');
  for (const [used, left] of [
    [0, '100'], [0.04, '99.96'], [99.96, '0.04'], [100, '0'],
    [1e-10, '<100'], [99.9999999999, '<0.01'], [1e-16, '<100'],
  ]) {
    f.usage(window(used));
    const result = await f.event(prompt);
    const text = used === 100 ? result.block : result.additionalContext[0];
    assert.ok(text.includes(' · ' + left + '% remaining.'));
  }
});

test('session overrides and opt-outs expire on a chat change and exclude subagents', async () => {
  const f = await fixture({ warning_remaining: 35, pause_remaining: 15 });
  f.usage(window(89.8));
  assert.match(await f.command('20/10.2'), /20%.*10.2%/);
  assert.ok((await f.event(prompt)).block);
  assert.match(await f.command('5/15'), /higher number first/);
  assert.match(await f.command(), /20%.*10.2%/);
  await f.command('off');
  const reads = f.reads();
  assert.deepEqual(await f.event(prompt), {});
  assert.deepEqual(await f.event(batch, {}, { session_id: 'child', agent_id: 'child' }), {});
  assert.deepEqual(await f.event(batch), {});
  assert.equal(f.reads(), reads);
  assert.match(await f.command('on'), /20%.*10.2%/);
  assert.ok((await f.event(prompt)).block);
  await f.command('off');
  f.switchTo('fresh');
  assert.match(await f.command(), /35%.*15%/);
  assert.ok((await f.event(prompt)).block);
  await f.command('off', 'plugin');
  assert.ok((await f.event(prompt)).block);
});

test('earlier hook decisions survive, and invalid settings can be corrected in place', async () => {
  const notices = [];
  const f = await fixture({ warning_remaining: 10, pause_remaining: 10 }, { toast: message => notices.push(message) });
  f.usage(window(95));
  assert.match(await f.command(), /Invalid thresholds/);
  assert.deepEqual(await f.event(prompt), {});
  assert.deepEqual(await f.event(prompt), {});
  assert.equal(notices.length, 1);
  assert.match(notices[0], /No automatic pause/);
  assert.match(await f.command('30/15'), /30%.*15%/);
  const reads = f.reads();
  for (const decision of [{ block: 'Earlier decision' }, { preventContinuation: true }]) {
    assert.strictEqual(await f.event(prompt, decision), decision);
  }
  assert.equal(f.reads(), reads);
  assert.ok((await f.event(prompt)).block);
});

test('suppressing the original prompt preserves privacy without bypassing quota checks', async () => {
  const f = await fixture();
  const previous = { suppressOriginalPrompt: true, additionalContext: ['earlier hook'] };
  f.usage(window(85));
  const warning = await f.event(prompt, previous);
  assert.equal(warning.suppressOriginalPrompt, true);
  assert.equal(warning.additionalContext[0], 'earlier hook');
  assert.match(warning.additionalContext[1], /save progress/);
  f.usage(window(95));
  const held = await f.event(prompt, previous);
  assert.equal(held.suppressOriginalPrompt, true);
  assert.deepEqual(held.additionalContext, ['earlier hook']);
  assert.match(held.block, /5% remaining/);
});

test('optional checks start on the opening sentence, cover this prompt and stay in this chat', async () => {
  const f = await fixture({ on_mention_only: true, warning_remaining: 30, pause_remaining: 15 });
  f.usage(window(75));
  assert.match(await f.command(), /Use Soft Landing\..*soft-landing-quota on/);
  assert.deepEqual(await f.event(prompt), {});
  assert.equal(f.reads(), 0);
  const start = { prompt: 'Use Soft Landing. Fix the login timeout.' };
  const result = await f.event(prompt, { suppressOriginalPrompt: true }, start);
  assert.equal(result.suppressOriginalPrompt, true);
  assert.match(result.additionalContext[0], /25% remaining/);
  assert.doesNotMatch(JSON.stringify(result), /login timeout/);
  assert.deepEqual(await f.event(batch), {});
  f.usage(window(85));
  assert.equal((await f.event(batch)).preventContinuation, true);
  assert.ok((await f.event(prompt)).block);

  f.switchTo('fresh');
  assert.deepEqual(await f.event(batch), {});
  assert.deepEqual(await f.event(prompt), {});
  assert.ok((await f.event(prompt, {}, { prompt: '  use soft LANDING.' })).block);
});

test('only an invitation confirms activation and tells a missing reading from a healthy one', async () => {
  const notices = [];
  const f = await fixture({ on_mention_only: true }, { toast: message => notices.push(message) });
  const invite = { prompt: 'Use Soft Landing. private message' };
  assert.deepEqual(await f.event(prompt), {});
  assert.deepEqual(notices, []);
  assert.deepEqual(await f.event(prompt, {}, invite), {});
  assert.match(notices[0], /Checks on.*5h 15%.*7d 10%.*Waiting for Claude Code/);
  f.usage(window(14));
  assert.deepEqual(await f.event(prompt, {}, invite), {});
  assert.equal(notices.length, 1);
  f.switchTo('another');
  assert.deepEqual(await f.event(prompt, {}, invite), {});
  assert.match(notices[1], /Checks on.*5h 15%.*7d 10%.*86% remaining/);
  assert.doesNotMatch(notices.join(' '), /private message/);
  f.switchTo('critical');
  f.usage(window(99));
  assert.ok((await f.event(prompt, {}, invite)).block);
  assert.equal(notices.length, 2);
});

test('checking setup reveals the loaded mode even after activation and session overrides', async () => {
  for (const selected of [false, true]) {
    const notices = [];
    const f = await fixture({ on_mention_only: selected }, { toast: message => notices.push(message) });
    const scope = selected ? 'Selected chats by default. ' : 'All chats by default. ';
    const active = scope + 'Checks on for this chat.';
    f.usage(window(14));
    const initial = await f.command();
    assert.ok(initial.startsWith(selected ? scope + 'Start a prompt' : active));
    const before = f.reads();
    assert.deepEqual(await f.event(prompt, {}, { prompt: 'Use Soft Landing' }), {});
    assert.equal(f.reads(), before + 1);
    assert.ok(notices[0].startsWith(active));
    assert.equal(await f.command(), notices[0]);
    assert.ok((await f.command('off')).startsWith(scope + 'Soft Landing is off'));
    assert.ok((await f.command('30/15')).startsWith(active + ' Warn at 30%'));
    f.switchTo('fresh');
    assert.equal(await f.command(), initial);
  }
});

test('standalone activation reflects the current chat thresholds without a second check', async () => {
  const notices = [];
  const f = await fixture({}, { toast: message => notices.push(message) });
  f.usage(window(14));
  await f.command('25.1/10.2');
  const before = f.reads();
  assert.deepEqual(await f.event(prompt, {}, { prompt: 'Use Soft Landing' }), {});
  assert.equal(f.reads(), before + 1);
  assert.match(notices.at(-1), /Warn at 25.1% · Pause at 10.2%.*86% remaining/);
});

test('a missing notification surface cannot suppress a warning, a hold or a tool stop', async () => {
  const f = await fixture({ on_mention_only: true }, { toast() { throw new Error('No UI'); } });
  f.usage(window(86));
  const warning = await f.event(prompt, {}, { prompt: 'Use Soft Landing. Fix the timeout.' });
  assert.match(warning.additionalContext[0], /14% remaining/);
  f.usage(window(95));
  assert.equal((await f.event(batch)).preventContinuation, true);
  assert.ok((await f.event(prompt)).block);
});

test('a standalone invitation shows a low reading without asking to save until there is a task', async () => {
  const notices = [];
  const f = await fixture({ on_mention_only: true }, { toast: message => notices.push(message) });
  f.usage(window(85));
  assert.deepEqual(await f.event(prompt, {}, { prompt: 'Use Soft Landing' }), {});
  assert.match(notices[0], /Checks on.*15% remaining/);
  assert.deepEqual(await f.event(batch), {});
  assert.match((await f.event(prompt)).additionalContext[0], /15% remaining.*save progress/);
});

test('classic hooks can activate without prompt.submit and reject known background sources', async () => {
  const f = await fixture({ on_mention_only: true }, undefined, true);
  const invite = { prompt: 'Use Soft Landing. Fix the issue.' };
  f.usage(window(95));
  for (const source of ['system', 'loop_wakeup', 'schedule_wakeup', 'poll_event', 'unknown']) {
    assert.deepEqual(await f.event(prompt, {}, { ...invite, source }), {});
    assert.deepEqual(await f.event(batch), {});
    assert.deepEqual(await f.event(prompt, {}, { source: 'user' }), {});
  }
  assert.equal(f.reads(), 0);
  for (const source of ['user', 'sdk', undefined]) {
    f.switchTo(source ?? 'legacy');
    assert.ok((await f.event(prompt, {}, { ...invite, source })).block);
  }
});

test('injected prompts preserve recovery and still enforce the pause threshold', async () => {
  const f = await fixture();
  for (const source of ['system', 'loop_wakeup', 'schedule_wakeup', 'poll_event']) {
    f.switchTo(source);
    f.usage(window(95));
    assert.ok((await f.event(prompt, {}, { source })).block);
    assert.equal((await f.event(batch)).preventContinuation, true);
    f.usage(window(85));
    assert.deepEqual(await f.event(prompt, {}, { source, prompt_id: 'background' }), {});
    if (source !== 'poll_event') assert.deepEqual(await f.event(batch, {}, { prompt_id: 'background' }), {});
    f.usage(window(15));
    const next = await f.event(prompt, {}, { source: 'user', prompt: 'Continue.' });
    assert.match(next.additionalContext[0], /verify the last action/);
    assert.deepEqual(await f.event(prompt), {});
  }
});

test('a poll at enqueue time leaves the current task eligible for one save', async () => {
  const f = await fixture();
  const poll = { source: 'poll_event', prompt_id: 'queued' };
  await f.event(prompt, {}, { source: 'sdk', prompt_id: 'work' });
  f.usage(window(85));
  assert.deepEqual(await f.event(prompt, {}, poll), {});
  assert.match((await f.event(batch, {}, { prompt_id: 'work' })).additionalContext[0], /save progress/);
  assert.deepEqual(await f.event(prompt, {}, poll), {});
  assert.deepEqual(await f.event(batch, {}, { prompt_id: 'work' }), {});
});

test('the enclosing submission identifies injected prompts when the classic hook omits source', async () => {
  const f = await fixture({ on_mention_only: true });
  const invite = () => f.event(prompt, {}, { prompt: 'Use Soft Landing. Fix this.', prompt_id: 'work' });
  f.usage(window(95));
  for (const kind of ['plugin', 'task-notification', 'scheduled-trigger', 'peer']) {
    assert.deepEqual(await f.submit(kind, invite), {});
  }
  await assert.rejects(f.submit('plugin', async () => { throw new Error('cancelled'); }), /cancelled/);
  assert.equal(f.reads(), 0);
  for (const kind of ['composer', 'bridge', 'sdk']) {
    f.switchTo(kind);
    assert.ok((await f.submit(kind, invite)).block);
  }
  f.usage(window(10));
  await f.submit('sdk', invite);
  f.usage(window(85));
  assert.deepEqual(await f.submit('plugin', invite), {});
  assert.match((await f.event(batch, {}, { prompt_id: 'work' })).additionalContext[0], /save progress/);
});

test('stopping an invitation-only tool batch cannot create or erase a recovery reminder', async () => {
  for (const on_mention_only of [true, false]) {
    const f = await fixture({ on_mention_only });
    const stopInvitation = async () => {
      f.usage(window(85));
      const ask = { source: 'user', prompt: 'Use Soft Landing', prompt_id: 'invite' };
      assert.deepEqual(await f.event(prompt, {}, ask), {});
      assert.deepEqual(await f.event(batch, {}, { prompt_id: 'invite' }), {});
      f.usage(window(95));
      assert.equal((await f.event(batch, {}, { prompt_id: 'invite' })).preventContinuation, true);
      f.usage(window(15));
      return f.event(prompt, {}, { source: 'sdk', prompt: 'Continue.', prompt_id: 'work' });
    };
    assert.deepEqual(await stopInvitation(), {});
    f.usage(window(95));
    assert.equal((await f.event(batch, {}, { prompt_id: 'work' })).preventContinuation, true);
    assert.match((await stopInvitation()).additionalContext[0], /verify the last action/);
  }
});

test('a first prompt can enable checks before Claude has reported any usage', async () => {
  const f = await fixture({ on_mention_only: true });
  const result = await f.event(prompt, {}, { prompt: 'Use Soft Landing. Fix the login timeout.' });
  assert.deepEqual(result, {});
  assert.equal(f.reads(), 1);
  f.usage(window(86));
  assert.match((await f.event(batch)).additionalContext[0], /14% remaining/);
});

test('a standalone invitation needs no final punctuation and protects later prompts in this chat', async () => {
  const f = await fixture({ on_mention_only: true });
  f.usage(window(96));
  for (const value of ['Use Soft Landing', '  USE soft landing\r\n']) {
    f.switchTo(value);
    assert.deepEqual(await f.event(prompt), {});
    assert.ok((await f.event(prompt, {}, { prompt: value })).block);
    assert.ok((await f.event(prompt)).block);
  }
});

test('quotes, other sentences, blocked prompts, subagents and tool output cannot enable checks', async () => {
  const f = await fixture({ on_mention_only: true });
  const start = { prompt: 'Use Soft Landing. Fix the login timeout.' };
  f.usage(window(99));
  for (const value of ['Please use Soft Landing.', 'Use Soft Landing: false', 'Use Soft Landing.Now', 'Use Soft Landing\nas the title.',
    '"Use Soft Landing."', 'Use Soft Landing!', 'Example:\nUse Soft Landing.', [start.prompt], null]) {
    assert.deepEqual(await f.event(prompt, {}, { prompt: value }), {});
  }
  for (const decision of [{ block: 'Earlier decision' }, { preventContinuation: true }]) {
    assert.strictEqual(await f.event(prompt, decision, start), decision);
  }
  assert.deepEqual(await f.event(prompt, {}, { ...start, agent_id: 'child' }), {});
  assert.deepEqual(await f.event(batch, {}, { ...start, tool_calls: [{ tool_response: start.prompt }] }), {});
  await f.command('on', 'plugin');
  assert.deepEqual(await f.event(prompt), {});
  assert.equal(f.reads(), 0);
});

test('explicit off overrides the opening sentence until the user turns checks on or sets thresholds', async () => {
  const f = await fixture({ on_mention_only: true });
  f.usage(window(95));
  assert.match(await f.command('on'), /15%.*10%.*3%/);
  assert.ok((await f.event(prompt)).block);
  await f.command('off');
  const start = { prompt: 'Use Soft Landing. Fix the login timeout.' };
  assert.deepEqual(await f.event(prompt, {}, start), {});
  assert.match(await f.command(), /off/);
  assert.match(await f.command('30/15'), /30%.*15%/);
  assert.ok((await f.event(prompt)).block);
  await f.command('off');
  f.switchTo('fresh');
  assert.deepEqual(await f.event(prompt), {});
  assert.ok((await f.event(prompt, {}, start)).block);
  assert.match(await f.command(), /15%.*10%.*3%/);
});

test('background submissions with their own IDs cannot reopen a foreground save request', async () => {
  for (const source of ['system', 'loop_wakeup', 'schedule_wakeup', 'poll_event', 'unknown', 'plugin']) {
    const f = await fixture();
    const work = { prompt_id: 'work' };
    const background = { prompt_id: 'background' };
    f.usage(window(85));
    const warning = await f.event(prompt, {}, { ...work, source: 'user' });
    assert.match(warning.additionalContext[0], /save progress/);
    const result = source === 'plugin'
      ? await f.submit('plugin', () => f.event(prompt, {}, background))
      : await f.event(prompt, {}, { ...background, source });
    assert.deepEqual(result, {});
    assert.deepEqual(await f.event(batch, {}, work), {}, source);
    f.usage(window(95));
    assert.equal((await f.event(batch, {}, work)).preventContinuation, true);
    f.usage(window(85));
    const next = await f.event(prompt, {}, { source: 'user', prompt_id: 'next' });
    assert.match(next.additionalContext[0], /verify the last action/);
    assert.deepEqual(next.additionalContext.slice(1), warning.additionalContext);
    assert.deepEqual(await f.event(batch, {}, { prompt_id: 'next' }), {});
  }
});

test('only a direct standalone save request can pass a critical Claude hold', async () => {
  const text = 'Soft Landing, save my place.';
  for (const kind of ['five_hour', 'seven_day']) {
    const f = await fixture({ on_mention_only: true });
    const send = (value = text, extra = {}, origin = 'composer', prior = {}) =>
      f.submit(origin, () => f.event(prompt, prior, { prompt: value, source: 'user' }), { text: value, ...extra });
    f.usage(window(97, kind));
    assert.deepEqual(await send(), {});
    await f.command('on');
    const held = await send('Work');
    assert.match(held.block, /soft-landing-quota off/);
    assert.ok(held.block.includes(text));
    const save = await send();
    assert.equal(save.block, undefined);
    assert.match(save.additionalContext[0], /save only/i);
    assert.equal((await f.event(batch)).preventContinuation, true);
    for (const value of [text + ' Publish it.', '"' + text + '"', text + '\nRun a command', 'save']) {
      assert.ok((await send(value)).block);
    }
    function rejectedSave(result) {
      assert.equal(result.suppressOriginalPrompt, true);
      assert.ok(!result.block.includes(text), result.block);
      assert.match(result.block, /saved nothing.*\/usage.*soft-landing-quota off.*soft-landing-quota on/);
      assert.match(result.block, /notes.txt/);
    }
    for (const extra of [{ attachments: [{}] }, { isMeta: true }, { turnId: 'other' }, { command: {} }, { context: ['extra'] }]) {
      rejectedSave(await send(text, extra));
    }
    rejectedSave(await f.event(prompt, {}, { prompt: text, source: 'user' }));
    rejectedSave(await send(text, {}, 'plugin'));
    rejectedSave(await send(text, {}, 'composer', { suppressOriginalPrompt: true }));
    rejectedSave(await f.event(prompt, {}, { prompt: text, source: 'system' }));
    await f.command('off');
    assert.deepEqual(await send('Work'), {});
    await f.command('on');
    assert.ok((await send('Work')).block);
    f.usage(window(94.99, kind));
    assert.ok((await send('Work')).additionalContext);
    f.usage(window(90, kind));
    assert.ok((await send('Work')).additionalContext);
    f.usage(window(79.99, kind));
    assert.deepEqual(await send('Work'), {});
    f.usage();
    assert.deepEqual(await send(), {});
  }
});

test('the original pause setting still holds a save without trusted submission metadata', async () => {
  const f = await fixture({ pause_remaining: 10 });
  f.usage(window(90));
  assert.match((await f.event(prompt, {}, { prompt: 'Soft Landing, save my place.' })).block, /\/soft-landing-quota off/);
});

test('a composer save cannot authorize another submission or carry an attachment', async () => {
  const f = await fixture();
  f.usage(window(95));
  const text = 'Soft Landing, save my place.';
  const submit = next => f.submit('composer', next, { text });
  const event = extra => f.event(prompt, {}, { prompt: text, ...extra });
  assert.ok((await submit(() => event({ attachments: [{ type: 'document' }] }))).block);
  assert.ok((await submit(() => event({ source: 'sdk' }))).block);
  assert.ok((await submit(() => submit(() => event()))).block);
  assert.ok((await event()).block);
  assert.ok((await submit(() => event())).additionalContext);
  assert.ok((await event()).block);
});

test('Claude reports lost quota once per outage without blocking or prompting the model', async () => {
  const notices = [];
  const f = await fixture({}, { toast: text => notices.push(text) });
  const work = { prompt_id: 'work' };
  assert.deepEqual(await f.event(prompt, {}, work), {});
  assert.deepEqual(notices, []);
  f.usage(window(12));
  await f.event(prompt, {}, work);
  f.usage(new Error('sensitive diagnostics'));
  await f.event(batch, {}, { ...work, agent_id: 'child' });
  await f.event(prompt, {}, { source: 'system', prompt_id: 'other' });
  assert.deepEqual(notices, []);
  await f.event(prompt, {}, work);
  assert.equal(notices.length, 1);
  assert.match(notices[0], /Quota unavailable.*No automatic pause.*\/usage.*save my place/);
  assert.doesNotMatch(notices[0], /sensitive|private/);
  assert.deepEqual(await f.event(batch, {}, work), {});
  await f.event(prompt, {}, work);
  assert.equal(notices.length, 1);
  f.usage(window(85));
  assert.ok((await f.event(batch, {}, work)).additionalContext);
  f.usage(window(99, 'five_hour', iso(-1)));
  assert.deepEqual(await f.event(batch, {}, work), {});
  assert.equal(notices.length, 2);
  f.usage(window(95));
  assert.equal((await f.event(batch, {}, work)).preventContinuation, true);
  f.usage();
  assert.match((await f.event(prompt)).additionalContext[0], /verify the last action/);
  assert.equal(notices.length, 3);
});

test('Claude quota loss follows selected chat, explicit status and off boundaries', async () => {
  const notices = [];
  const f = await fixture({ on_mention_only: true }, { toast: text => notices.push(text) });
  f.usage(window(12));
  await f.event(prompt);
  f.usage();
  await f.event(prompt);
  assert.deepEqual(notices, []);
  f.usage(window(12));
  await f.command('on');
  f.usage();
  await f.event(prompt);
  assert.equal(notices.length, 1);
  f.usage(window(12));
  await f.event(prompt);
  f.usage();
  await f.event(prompt, {}, { prompt: 'Use Soft Landing.' });
  await f.event(prompt);
  assert.equal(notices.length, 2);
  assert.match(notices[1], /Waiting for Claude Code/);
  f.usage(window(12));
  await f.event(prompt);
  await f.command('off');
  f.usage();
  await f.event(prompt);
  await f.command('on');
  await f.event(prompt);
  assert.equal(notices.length, 2);
});

test('Claude ranks each reported window by its own urgency before comparing usage', async () => {
  for (const [five, week, expected, hold] of [
    [86, 91, '7d · 9%', false], [85, 89, '5h · 15%', false],
    [96, 96.5, '5h · 4%', true], [94, 97, '7d · 3%', true],
  ]) {
    const windows = [window(five), window(week, 'seven_day')];
    for (const order of [windows, windows.slice().reverse()]) {
      const f = await fixture();
      f.usage(...order);
      const result = await f.event(prompt);
      assert.ok((hold ? result.block : result.additionalContext[0]).includes(expected));
      assert.doesNotMatch(await f.command(), /Also waiting/);
      assert.equal(f.reads(), 2);
    }
  }
});

test('Claude applies inclusive thresholds without adding a missing window', async () => {
  for (const [kind, warn, pause] of [['five_hour', 85, 95], ['seven_day', 90, 97], ['spend_limit', 80, 95]]) {
    const f = await fixture();
    f.usage(window(warn - 0.001, kind));
    assert.deepEqual(await f.event(prompt), {});
    for (const used of [warn, pause - 1, pause - 0.001]) {
      f.usage(window(used, kind));
      assert.ok((await f.event(prompt)).additionalContext);
    }
    f.usage(window(pause, kind));
    assert.ok((await f.event(prompt)).block);
    assert.equal((await f.event(batch)).preventContinuation, true);
  }
});

test('legacy settings stay global and only valid single-line user pairs override a session', async () => {
  for (const options of [{ warning_remaining: 20, pause_remaining: 5 }, { warning_remaining: 20 }, { pause_remaining: 5 }]) {
    const f = await fixture(options);
    f.usage(window(96, 'seven_day'));
    assert.ok((await f.event(prompt)).block);
    assert.match(await f.command('15/\n3'), /Choose/);
    assert.match(await f.command('15/3', 'plugin'), /from your chat/);
    assert.ok((await f.event(prompt)).block);
    await f.command('15% / 3%');
    assert.ok((await f.event(prompt)).additionalContext);
    f.switchTo('other');
    assert.ok((await f.event(prompt)).block);
  }
});
