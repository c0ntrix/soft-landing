import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { register } from '../skills/claude/register.js';

const now = Date.parse('2026-12-28T12:00:00Z');
const session = 'bfa72b61-8fd3-48a7-8169-81c9fd2b5cec';

// Only the host owns persistence. Pass its JSON between independent processes.
async function simulate(register, { data, events, selected }) {
  const handlers = {};
  register((name, ...args) => { handlers[name] = args.at(-1); }, { on_mention_only: selected });
  const results = [];
  for (const { id = session, root = '/private/project', at = now, critical, batch, command,
    prompt = 'Continue.', source = 'user', denied, conflict } of events) {
    const host = {
      session: { id: async () => id, root: async () => root, usage: async () => {
        if (!critical) throw new Error('No reading after restart');
        return { rateLimits: [{ kind: 'seven_day', percentUsed: 95, resetsAt: new Date(at + 3600000).toISOString() }] };
      } },
      clock: { now: async () => at },
      store: {
        async get(key, { isVersioned }) {
          if (denied) throw new Error('Host refused storage');
          if (!isVersioned) throw new Error('Expected versioned read');
          return structuredClone(data[key] ?? { version: 0 });
        },
        async set(key, value, { ifVersion }) {
          if (conflict || ifVersion !== (data[key]?.version ?? 0)) return { isSet: false };
          data[key] = { value, version: ifVersion + 1 };
          return { isSet: true, version: ifVersion + 1 };
        },
      },
    };
    const name = batch ? 'PostToolBatch' : 'UserPromptSubmit';
    const input = { session_id: id, cwd: root, hook_event_name: name, prompt_id: 'private-id',
      ...(batch ? {} : { prompt, source }) };
    results.push(command ? await handlers['command.run'](host, { args: command }) :
      await handlers['classic.' + name](host, input, async () => ({})));
  }
  return { data, results };
}

const pause = { critical: true, batch: true };
const guidance = /verify the last action before retrying it.*save may be missing/;

test('Claude reminds the same project once after a process restart even without quota data', t => {
  const home = mkdtempSync(join(tmpdir(), 'sl-restart-'));
  t.after(() => rmSync(home, { force: true, recursive: true }));
  const url = new URL('../skills/claude/register.js', import.meta.url);
  const code = 'import { register } from ' + JSON.stringify(url.href) + '; import { readFileSync } from "node:fs";' +
    'const now = ' + now + ', session = ' + JSON.stringify(session) + ';' + simulate.toString() +
    '; console.log(JSON.stringify(await simulate(register, JSON.parse(readFileSync(0, "utf8")))))';
  let data = {};
  function run(...events) {
    const child = spawnSync(process.execPath, ['--input-type=module', '-e', code], {
      cwd: home, env: { HOME: home, USERPROFILE: home, SystemRoot: process.env.SystemRoot || '' },
      input: JSON.stringify({ data, events }), encoding: 'utf8', timeout: 10000,
    });
    assert.equal(child.status, 0, child.stderr);
    const out = JSON.parse(child.stdout);
    data = out.data;
    assert.doesNotMatch(JSON.stringify(data), /private|bfa72b61|Continue|review draft/);
    return out.results;
  }
  assert.equal(run({ prompt: 'review draft' }, pause)[1].preventContinuation, true);
  assert.deepEqual(run({ id: 'another' }, { root: '/elsewhere' }, { source: 'system' }), [{}, {}, {}]);
  assert.ok(run({ critical: true })[0].block);
  assert.deepEqual(run({ prompt: 'Use Soft Landing.' }), [{}]);
  assert.match(JSON.stringify(run({})), guidance);
  assert.deepEqual(run({}), [{}]);
});

test('a restart keeps selected chats opt-in and respects off, expiry and eviction', async () => {
  const data = {};
  const run = async (events, selected = false) => (await simulate(register, { data, events, selected })).results;
  await run([pause]);
  assert.deepEqual(await run([{}], true), [{}]);
  assert.match(JSON.stringify(await run([{ prompt: 'Use Soft Landing. Continue.' }], true)), guidance);
  await run([pause]);
  await run([{ command: 'off' }]);
  assert.deepEqual(await run([{}]), [{}]);
  await run([pause]);
  assert.deepEqual(await run([{ at: now + 8 * 86400000 }]), [{}]);
  await run(Array.from({ length: 33 }, (_, i) => ({ ...pause, id: 'chat-' + i })));
  assert.equal(data.recentPauses.value.length, 32);
  assert.deepEqual(await run([{ id: 'chat-0' }]), [{}]);
  assert.match(JSON.stringify(await run([{ id: 'chat-32', at: now + 7 * 86400000 }])), guidance);
});

test('storage failures preserve the stop and local reminder without replacing corrupt or contested state', async () => {
  for (const problem of [{ denied: true }, { conflict: true }, {}]) {
    const data = Object.keys(problem).length ? {} : { recentPauses: { version: 1, value: ['broken'] } };
    const before = structuredClone(data);
    const { results } = await simulate(register, { data, events: [{ ...pause, ...problem }, { root: '/other' }, {}, {}] });
    assert.equal(results[0].preventContinuation, true);
    assert.deepEqual(results[1], {});
    assert.match(JSON.stringify(results[2]), guidance);
    assert.deepEqual(results[3], {});
    assert.deepEqual(data, before);
  }
  const data = {};
  await simulate(register, { data, events: [pause] });
  const before = structuredClone(data);
  await simulate(register, { data, events: [{ conflict: true }] });
  assert.deepEqual(data, before);
});
