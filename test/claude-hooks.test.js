import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import fs, { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { text } from 'node:stream/consumers';
import { finished } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';
import { claudeEvent } from '#app/claude-hooks.js';

const script = fileURLToPath(import.meta.resolve('#app/claude-hooks.js'));
const epoch = 1800000000;
const meter = (used_percentage, resets_at = epoch + 3600) => ({ used_percentage, resets_at });

// Keep the existing correction and expiry scenarios on their explicit 20/10 policy.
function fixture(t, thresholds = { warningRemaining: 20, handoffRemaining: 10 }) {
  const root = mkdtempSync(join(tmpdir(), 'soft-landing-claude-'));
  t.after(() => rmSync(root, { force: true, recursive: true }));
  const dir = join(root, "session's files"), cwd = join(root, 'test project');
  mkdirSync(dir, { mode: 0o700 });
  mkdirSync(cwd);
  const session = { cwd, session_id: 'fc7bd74e-ed34-4079-b8ea-7dc26cc64ec1' };
  const policy = { cwd, sessionId: session.session_id, ...thresholds };
  writeFileSync(join(dir, 'policy.json'), JSON.stringify(policy), { mode: 0o600 });
  let now = epoch * 1000;
  const status = (rate_limits, extra) => claudeEvent(dir, 'status', { ...session, rate_limits, ...extra }, now);
  const report = (used, requests, total_api_duration_ms) => status({ five_hour: meter(used) },
    { prompt_cache: { requests }, cost: { total_api_duration_ms } });
  const hook = (hook_event_name, extra, project = cwd) =>
    claudeEvent(dir, 'hook', { ...session, hook_event_name, ...extra }, now, project);
  return { dir, session, status, report, hook, advance(seconds) { now += seconds * 1000; } };
}

// Run a second event at a precise point in the first, without timing sleeps.
function interleave(t, method, event) {
  const original = fs[method];
  const mock = t.mock.method(fs, method, (...args) => {
    mock.mock.restore();
    syncBuiltinESMExports();
    return event(() => original(...args));
  });
  syncBuiltinESMExports();
  t.after(() => { mock.mock.restore(); syncBuiltinESMExports(); });
}

test('a late status publication cannot erase a pause from another process', t => {
  const { dir, session } = fixture(t);
  const reset = Math.floor(Date.now() / 1000) + 3600;
  const input = used => ({ ...session, rate_limits: { five_hour: meter(used, reset) } });
  interleave(t, 'renameSync', publish => {
    const later = spawnSync(process.execPath, [script, dir, 'status'], {
      input: JSON.stringify(input(95)), encoding: 'utf8', timeout: 5000,
    });
    assert.equal(later.status, 0, later.stderr);
    assert.match(later.stdout, /pause.*5h 5% left/);
    return publish();
  });
  assert.match(claudeEvent(dir, 'status', input(45)), /pause.*5h 5% left/);
  const hook = hook_event_name => claudeEvent(dir, 'hook', { ...session, hook_event_name });
  assert.equal(hook('UserPromptSubmit').decision, 'block');
  assert.equal(hook('PostToolBatch').continue, false);
  assert.match(claudeEvent(dir, 'status', input(46)), /pause.*last reported 5h 5% left/);
});

test('overlapping updates preserve resets, independent windows and their original ages', t => {
  const { dir, status, hook, advance } = fixture(t);
  status({ five_hour: meter(30) });
  interleave(t, 'renameSync', publish => {
    advance(10);
    status({ five_hour: meter(5, epoch + 7200) });
    return publish();
  });
  status({ five_hour: meter(99), seven_day: meter(93) });
  assert.match(hook('PostToolBatch').stopReason, /7d 7% left/);
  advance(169);
  assert.match(status({ spend_limit: meter(2) }), /pause.*7d 7% left/);
  assert.equal(readdirSync(dir).length, 2, 'one policy and one merged snapshot');
  advance(1);
  assert.deepEqual(hook('UserPromptSubmit'), {});
  assert.match(status(), /5h 95% left.*stale/);
});

test('a reader retries when a concurrent update retires the whole listing', t => {
  const { status, hook } = fixture(t);
  status({ five_hour: meter(40) });
  interleave(t, 'readdirSync', list => {
    const files = list();
    status({ five_hour: meter(95) });
    return files;
  });
  assert.equal(hook('UserPromptSubmit').decision, 'block');
});

test('merging concurrent redraws keeps an existing warning claim and the original age', t => {
  const { status, hook, advance } = fixture(t);
  const warning = { five_hour: meter(85) };
  interleave(t, 'renameSync', publish => {
    advance(10);
    status(warning);
    assert.ok(hook('UserPromptSubmit').hookSpecificOutput);
    return publish();
  });
  status(warning);
  assert.deepEqual(hook('PostToolBatch'), {});
  advance(170);
  assert.match(status(warning), /stale.*no automatic pause/);
});

test('absent, invalid and expired meters never become quota estimates or prompt blocks', t => {
  const { dir, status, hook } = fixture(t);
  const other = { context_window: { used_percentage: 100 }, cost: { total_cost_usd: 100 }, spend_limit: meter(100) };
  assert.match(status(undefined, other), /quota unavailable/);
  assert.match(status({ other: meter(100) }), /quota unavailable/);
  for (const five_hour of [null, {}, meter('94'), meter(null), meter(-1), meter(101), meter(94, epoch),
    meter(94, 'invalid'), meter(94, (epoch + 3600) * 1000), { used_percentage: 95 }, { resets_at: epoch + 30 }]) {
    assert.match(status({ five_hour }), /quota unavailable/);
  }
  assert.deepEqual(hook('UserPromptSubmit', { rate_limits: { seven_day: meter(99) } }), {});
  assert.deepEqual(hook('PostToolBatch'), {});
  assert.deepEqual(readdirSync(dir), ['policy.json']);
});

test('one save request per warning episode, including when a prompt arrives first', t => {
  const { status, hook, advance } = fixture(t);
  assert.match(status({ five_hour: meter(79.9) }), /5h 20.1% left/);
  assert.deepEqual(hook('PostToolBatch'), {});
  assert.match(status({ five_hour: meter(80) }), /warning.*5h 20% left/);
  const { systemMessage, hookSpecificOutput: warning } = hook('PostToolBatch');
  assert.match(systemMessage, /asked Claude to save progress.*portable-.*menu 4/);
  assert.equal(warning.hookEventName, 'PostToolBatch');
  assert.match(warning.additionalContext, /mcp__soft-landing__save_checkpoint/);
  assert.match(warning.additionalContext, /unconfirmed actions in uncertain/);
  assert.match(warning.additionalContext, /Report the returned ID.*save failed/);
  advance(15);
  status({ five_hour: meter(85), seven_day: meter(88) });
  assert.deepEqual(hook('PostToolBatch'), {});
  assert.deepEqual(hook('UserPromptSubmit'), {});
  status({ five_hour: meter(15, epoch + 7200), seven_day: meter(18, epoch + 7200) });
  advance(15);
  status({ seven_day: meter(80, epoch + 7200) });
  const request = hook('UserPromptSubmit');
  assert.equal(request.hookSpecificOutput.hookEventName, 'UserPromptSubmit');
  assert.equal(request.systemMessage, systemMessage);
  assert.deepEqual(hook('PostToolBatch'), {});
});

test('the tightest window stops the next batch and blocks prompts until a fresh recovery', t => {
  const { status, hook, advance } = fixture(t);
  assert.match(status({ five_hour: meter(85), seven_day: meter(90) }), /pause.*7d 10% left/);
  const pause = hook('PostToolBatch');
  assert.equal(pause.continue, false);
  assert.match(pause.stopReason, /7d 10% left/);
  assert.match(pause.stopReason, /save may be missing.*menu 4/);
  const block = hook('UserPromptSubmit');
  assert.equal(block.decision, 'block');
  assert.equal(block.hookSpecificOutput.suppressOriginalPrompt, true);
  assert.match(block.reason, /7d 10% left/);
  assert.match(block.reason, /reopen this session after reset/);
  advance(15);
  assert.match(status({ five_hour: meter(86), seven_day: null }), /pause.*last reported 7d/);
  assert.deepEqual(hook('PostToolBatch'), pause);
  assert.match(status({ seven_day: meter(5, epoch + 7200) }), /warning.*5h 14% left/);
  assert.match(hook('PostToolBatch').hookSpecificOutput.additionalContext, /mcp__soft-landing__save_checkpoint/);
});

test('a delayed reading from an older period cannot undo a new pause or refresh its age', t => {
  const { status, hook, advance } = fixture(t);
  status({ five_hour: meter(91, epoch + 7200) });
  advance(120);
  assert.match(status({ five_hour: meter(1) }), /pause.*last reported 5h 9%/);
  assert.equal(hook('UserPromptSubmit').decision, 'block');
  advance(60);
  assert.deepEqual(hook('UserPromptSubmit'), {});
});

test('lower usage in the same period cannot undo or prolong a pause, even with newer API activity', t => {
  const { status, hook, advance } = fixture(t);
  status({ five_hour: meter(99) }, { prompt_cache: { requests: 2 } });
  advance(120);
  assert.match(status({ five_hour: meter(55) }, { prompt_cache: { requests: 3 } }), /pause.*last reported 5h 1%/);
  assert.equal(hook('PostToolBatch').continue, false);
  advance(60);
  assert.match(status({ five_hour: meter(55) }), /stale.*no automatic pause/);
  assert.deepEqual(hook('UserPromptSubmit'), {});
  assert.match(status({ five_hour: meter(55, epoch + 7200) }), /quota.*5h 45% left/);
});

test('a confirmed correction can still require a pause after the higher reading expires', t => {
  for (const [first, corrected] of [[[95, 2], [94, 3]], [[95, undefined, 1000], [94, undefined, 1200]]]) {
    for (const delay of [120, 180]) {
      const { report, status, hook, advance } = fixture(t);
      report(...first);
      advance(delay);
      assert.match(report(...corrected), delay < 180 ? /last reported 5h 5%/ : /pause.*5h 6%/);
      advance(180 - delay);
      assert.match(status(), /pause.*5h 6% left/);
      assert.equal(hook('UserPromptSubmit').decision, 'block');
      assert.match(hook('PostToolBatch').stopReason, /5h 6% left/);
      advance(delay);
      assert.match(report(...corrected), /stale.*no automatic pause/);
      assert.deepEqual(hook('UserPromptSubmit'), {});
    }
  }
});

test('a later warning survives the expiry of both the peak and a corrected pause', t => {
  const { report, status, hook, advance } = fixture(t);
  report(95, 2);
  advance(60);
  report(94, 3);
  advance(60);
  report(88, 4);
  advance(60);
  assert.match(hook('PostToolBatch').stopReason, /5h 6% left/);
  advance(60);
  assert.match(status(), /warning.*5h 12% left/);
  assert.match(hook('UserPromptSubmit').hookSpecificOutput.additionalContext, /5h 12% left/);
  assert.deepEqual(hook('PostToolBatch'), {});
  advance(60);
  assert.match(report(88, 4), /stale.*no automatic pause/);
});

test('overlapping corrections replay readings before counter metadata in either file order', t => {
  const { report, hook, advance } = fixture(t);
  report(91, 2);
  advance(60);
  report(90, 3);
  advance(60);
  interleave(t, 'renameSync', publish => {
    advance(1);
    report(90, 4);
    return publish();
  });
  report(88, 4);
  advance(59);
  assert.equal(hook('UserPromptSubmit').decision, 'block');
  interleave(t, 'readdirSync', list => list().reverse());
  assert.equal(hook('UserPromptSubmit').decision, 'block');
});

test('a counter returning after a confirmed update cannot confirm that update twice', t => {
  for (const [missing, returning, advanced] of [
    [[undefined, 1100], [3, 1100], [4, 1100]],
    [[3, undefined], [undefined, 1100], [undefined, 1200]],
  ]) {
    const { report, hook, advance } = fixture(t);
    report(95, 2, 1000);
    advance(60);
    report(95, ...missing);
    advance(120);
    assert.equal(hook('UserPromptSubmit').decision, 'block');
    advance(60);
    assert.match(report(95, ...returning), /stale.*no automatic pause/);
    assert.deepEqual(hook('PostToolBatch'), {});
    assert.match(report(95, ...advanced), /pause.*5h 5% left/);
  }
});

test('a returning request count still allows an advancing API duration to confirm a correction', t => {
  const { report, hook, advance } = fixture(t);
  report(95, 2, 1000);
  advance(60);
  report(94, undefined, 1100);
  advance(180);
  assert.match(report(94, 2, 1200), /pause.*5h 6% left/);
  assert.equal(hook('UserPromptSubmit').decision, 'block');
  advance(180);
  assert.match(report(94, 2, 1200), /stale.*no automatic pause/);
});

test('redraws cannot reuse counters from ignored, delayed or incomplete reports', t => {
  for (const [first, second, redraw] of [
    [[95, 2], [55, 3], [95, 3]],
    [[95, 2, 1000], [95, 2, 1100], [95, undefined, 1100]],
    [[94, 8], [95, 6], [95, 7]],
    [[95, 8], [94, 8], [94, 7]],
    [[95], [94], [94]],
  ]) {
    const { report, hook, advance } = fixture(t);
    report(...first);
    advance(60);
    assert.match(report(...second), /pause.*5h 5% left/);
    advance(180);
    assert.match(report(...redraw), /stale.*no automatic pause/);
    assert.deepEqual(hook('PostToolBatch'), {});
  }
});

test('corrections survive missing and returning request counts without reusing them', t => {
  const { report, hook, advance } = fixture(t);
  report(95, 4);
  advance(60);
  report(94, 5, 1000);
  advance(180);
  assert.match(report(93, undefined, 1200), /pause.*5h 7% left/);
  assert.equal(hook('UserPromptSubmit').decision, 'block');
  advance(180);
  assert.match(report(93, 5, 1200), /stale.*no automatic pause/);
  assert.match(report(93, 6), /pause.*5h 7% left/);
  assert.equal(hook('PostToolBatch').continue, false);
});

test('overlapping confirmations and corrections keep their original ages and counters', t => {
  for (const usage of [55, 94]) {
    const { report, hook, advance } = fixture(t);
    report(95, 2);
    advance(60);
    interleave(t, 'renameSync', publish => {
      advance(60);
      report(usage, 4);
      return publish();
    });
    report(95, 3);
    advance(60);
    assert.equal(hook('UserPromptSubmit').decision, 'block');
    advance(60);
    assert.match(report(95, 4), usage === 94 ? /pause.*5h 6% left/ : /stale.*no automatic pause/);
    advance(60);
    assert.match(report(usage, 4), /stale.*no automatic pause/);
  }
});

test('a redraw cannot keep an unchanged window fresh or revive it after expiry', t => {
  const { status, hook, advance } = fixture(t);
  const weekly = { seven_day: meter(95, epoch + 604800) };
  const vitals = (requests, duration) => ({
    prompt_cache: { requests }, cost: { total_api_duration_ms: 2300, total_duration_ms: duration },
    context_window: { total_input_tokens: 15500, total_output_tokens: 1200, used_percentage: 8 },
  });
  status(weekly, vitals(2, 45000));
  advance(120);
  assert.match(status(weekly, { ...vitals(2, 165000), vim: { mode: 'NORMAL' } }), /last reported 7d 5%/);
  advance(60);
  assert.match(status({ five_hour: meter(8) }, vitals(3, 225000)), /5h 92% left.*stale/);
  assert.match(status(weekly, vitals(2, 225000)), /5h 92% left.*stale/);
  assert.deepEqual(hook('PostToolBatch'), {});
  assert.match(status(weekly, vitals(4, 225100)), /pause.*7d 5% left/);
  assert.equal(hook('UserPromptSubmit').decision, 'block');
});

test('late counters establish a baseline without extending an old reading until they advance', t => {
  for (const vitals of [
    n => ({ prompt_cache: { requests: n } }),
    n => ({ cost: { total_api_duration_ms: n * 1000 } }),
  ]) {
    for (const delay of [60, 190]) {
      const { status, hook, advance } = fixture(t);
      const low = { five_hour: meter(94) };
      status(low);
      advance(delay);
      status(low, vitals(3));
      advance(200 - delay);
      assert.match(status(low, vitals(3)), /stale.*no automatic pause/);
      assert.deepEqual(hook('UserPromptSubmit'), {});
      assert.match(status(low, vitals(4)), /pause.*5h 6% left/);
      assert.equal(hook('UserPromptSubmit').decision, 'block');
    }
  }
});

test('a new API response can confirm unchanged usage without prompt-cache telemetry, until reset', t => {
  const { status, hook, advance } = fixture(t);
  const usage = { five_hour: meter(90, epoch + 240) };
  status(usage, { cost: { total_api_duration_ms: 1200 } });
  advance(120);
  status(usage, { cost: { total_api_duration_ms: 2400 } });
  advance(60);
  assert.equal(hook('PostToolBatch').continue, false);
  advance(60);
  assert.match(status(usage, { cost: { total_api_duration_ms: 3200 } }), /unavailable/);
  assert.deepEqual(hook('UserPromptSubmit'), {});
  assert.match(status({ five_hour: meter(0, epoch + 18000) }), /5h 100% left/);
});

test('missing windows age independently and disappear at reset or after three minutes', t => {
  const { status, hook, advance } = fixture(t);
  status({ seven_day: meter(90), five_hour: meter(93, epoch + 60) });
  advance(60);
  assert.match(hook('PostToolBatch').stopReason, /7d/);
  advance(119);
  assert.match(status({ five_hour: meter(0, epoch + 7200) }), /pause.*7d/);
  assert.equal(hook('UserPromptSubmit').decision, 'block');
  advance(1);
  assert.deepEqual(hook('UserPromptSubmit'), {});
  assert.match(status(), /last reported 5h 100% left/);
  advance(180);
  assert.match(status(), /quota unavailable/);
});

test('configured decimal boundaries are inclusive and over-budget spend clamps to zero', t => {
  const { status, hook } = fixture(t, { warningRemaining: 25.1, handoffRemaining: 10.2 });
  assert.match(status({ spend_limit: meter(74.9) }), /warning.*spend 25.1% left/);
  assert.match(status({ spend_limit: meter(89.8) }), /pause.*spend 10.2% left/);
  assert.match(status({ spend_limit: meter(110.2, epoch + 31 * 86400) }), /pause.*spend 0% left/);
  assert.equal(hook('PostToolBatch').continue, false);
});

test('session, project and main-agent boundaries apply to both observation and control', t => {
  const { dir, status, hook } = fixture(t);
  const mismatches = [{ session_id: 'other' }, { cwd: dir }, { agent_id: 'teammate' }, { cwd: undefined }, { cwd: '.' }];
  for (const extra of mismatches) assert.match(status({ five_hour: meter(100) }, extra), /unavailable/);
  assert.deepEqual(hook('PostToolBatch'), {});
  status({ five_hour: meter(100) });
  for (const extra of mismatches) assert.deepEqual(hook('UserPromptSubmit', extra), {});
  assert.deepEqual(hook('PreToolUse'), {});
  assert.equal(hook('UserPromptSubmit').decision, 'block');
});

test('cd within the launch project keeps the pause, excluding sibling folders and links outside it', t => {
  const { dir, session, status, hook } = fixture(t);
  const root = session.cwd, src = join(root, 'src'), sibling = root + ' other', link = join(src, 'outside');
  mkdirSync(src);
  mkdirSync(sibling);
  symlinkSync(sibling, link, process.platform === 'win32' ? 'junction' : 'dir');
  const at = (cwd, project_dir = root) => ({ cwd, workspace: { project_dir, current_dir: cwd } });
  const low = { five_hour: meter(98) };
  assert.match(status(low, at(src)), /pause.*5h 2% left/);
  assert.equal(hook('PostToolBatch', { cwd: src }).continue, false);
  assert.equal(hook('UserPromptSubmit', { cwd: src }).decision, 'block');
  for (const cwd of [sibling, link, join(dir, 'policy.json'), join(src, 'missing')]) {
    assert.match(status(low, at(cwd)), /unavailable/);
    assert.deepEqual(hook('UserPromptSubmit', { cwd }), {});
  }
  assert.match(status(low, at(src, sibling)), /unavailable/);
  assert.deepEqual(hook('PostToolBatch', { cwd: src }, sibling), {});
  assert.equal(hook('UserPromptSubmit').decision, 'block');
});

test('CLI receives bounded JSON on stdin and keeps prompts, transcripts and credentials out of files and output', t => {
  const { dir, session } = fixture(t);
  const secret = 'private-test-data';
  const reset = Math.floor(Date.now() / 1000) + 3600;
  function run(mode, value, project = session.cwd) {
    const input = typeof value === 'string' ? value : JSON.stringify({ ...session, transcript_path: secret, ...value });
    const env = { ...process.env, CLAUDE_PROJECT_DIR: project };
    const result = spawnSync(process.execPath, [script, dir, mode], { input, encoding: 'utf8', cwd: session.cwd, env });
    assert.ifError(result.error);
    assert.equal(result.status, 0);
    assert.equal(result.stderr, '');
    assert.ok(!result.stdout.includes(secret));
    return mode === 'hook' ? JSON.parse(result.stdout) : result.stdout;
  }
  assert.match(run('status', { rate_limits: { five_hour: { ...meter(85, reset), token: secret } },
    prompt_cache: { requests: 4, extra: secret }, cost: { total_api_duration_ms: 1000, token: secret } }), /warning/);
  assert.deepEqual(run('hook', { hook_event_name: 'PostToolBatch' }, dir), {});
  assert.ok(run('hook', { hook_event_name: 'PostToolBatch', tool_calls: [{ tool_response: secret }] }).hookSpecificOutput);
  assert.deepEqual(run('hook', { hook_event_name: 'UserPromptSubmit', prompt: secret }), {});
  assert.match(run('status', '{' + secret), /unavailable/);
  const large = { hook_event_name: 'PostToolBatch', tool_calls: [{ tool_response: secret + ' '.repeat(4 * 1024 * 1024) }] };
  assert.match(run('hook', large).systemMessage, /could not check/);
  for (const name of readdirSync(dir)) {
    const file = join(dir, name);
    if (process.platform !== 'win32') assert.equal(statSync(file).mode & 0o777, 0o600);
    assert.ok(!readFileSync(file, 'utf8').includes(secret));
  }
  assert.deepEqual(readdirSync(session.cwd), []);
});

test('concurrent callbacks pause only verified events up to 4 MiB after a critical reading', async t => {
  const { dir, session } = fixture(t);
  const secret = 'private-payload-例';
  const reset = Math.floor(Date.now() / 1000) + 3600;
  async function run(mode, input) {
    const env = { ...process.env, CLAUDE_PROJECT_DIR: session.cwd };
    const child = spawn(process.execPath, [script, dir, mode], { env, cwd: session.cwd, timeout: 5000 });
    child.stdin.end(input);
    const [[code], stdout, stderr] = await Promise.all([
      once(child, 'close'), text(child.stdout), text(child.stderr), finished(child.stdin),
    ]);
    assert.equal(code, 0);
    assert.equal(stderr, '');
    assert.ok(!stdout.includes(secret));
    return mode === 'hook' ? JSON.parse(stdout) : stdout;
  }

  const status = JSON.stringify({ ...session, rate_limits: { five_hour: meter(95, reset) } });
  const line = await run('status', status);
  const batch = JSON.stringify({ ...session, hook_event_name: 'PostToolBatch', tool_calls: [{ tool_response: secret }] });
  const limit = batch + ' '.repeat(4 * 1024 * 1024 - Buffer.byteLength(batch));
  const prompt = JSON.stringify({ ...session, hook_event_name: 'UserPromptSubmit', prompt: secret });
  const large = JSON.stringify({ ...session, hook_event_name: 'PostToolBatch',
    tool_calls: [{ tool_response: secret + 'x'.repeat(12 * 1024 * 1024) + secret }], agent_id: 'other' });
  const [normal, exact, over, huge, block, skipped] = await Promise.all([
    run('hook', batch), run('hook', limit), run('hook', limit + ' '), run('hook', large), run('hook', prompt),
    run('status', status + ' '.repeat(4 * 1024 * 1024)),
  ]);
  assert.match(line, /pause threshold reached.*5h 5% left/);
  assert.equal(normal.continue, false);
  assert.deepEqual(exact, normal);
  assert.equal(block.decision, 'block');
  assert.deepEqual(Object.keys(over), ['systemMessage']);
  assert.match(over.systemMessage, /4 MiB.*No pause requested/);
  assert.deepEqual(huge, over);
  assert.match(skipped, /quota update skipped.*4 MiB/);
  assert.deepEqual(await run('hook', batch), normal);
  for (const name of readdirSync(dir)) assert.ok(!readFileSync(join(dir, name), 'utf8').includes(secret));
  assert.deepEqual(readdirSync(session.cwd), []);
});

test('Claude launcher applies window defaults and preserves explicit global pairs', t => {
  for (const [kind, warn, pause, settings] of [
    ['five_hour', 85, 95, {}], ['seven_day', 90, 97, {}], ['spend_limit', 80, 95, {}],
    ['seven_day', 80, 95, { warningRemaining: 20, handoffRemaining: 5 }],
  ]) {
    const { status, hook } = fixture(t, settings);
    assert.match(status({ [kind]: meter(warn - 0.001) }), /quota .*left/);
    assert.match(status({ [kind]: meter(warn) }), /warning/);
    assert.ok(hook('UserPromptSubmit').hookSpecificOutput.additionalContext);
    assert.match(status({ [kind]: meter(pause - 0.001) }), /warning/);
    assert.deepEqual(hook('PostToolBatch'), {});
    assert.match(status({ [kind]: meter(pause) }), /pause threshold/);
    assert.equal(hook('UserPromptSubmit').decision, 'block');
  }
});

test('Claude launcher keeps the more urgent reading through redraws', t => {
  const { status, hook } = fixture(t, {});
  assert.match(status({ five_hour: meter(85), seven_day: meter(89) }), /warning.*5h/);
  assert.match(status({ five_hour: meter(96), seven_day: meter(96.5) }), /pause threshold.*5h/);
  assert.match(status({ seven_day: meter(96.5) }), /last reported 5h/);
  assert.equal(hook('PostToolBatch').continue, false);
  assert.match(status({ seven_day: meter(97) }), /pause threshold.*7d/);
});
