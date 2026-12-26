import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { alive } from '../src/store.js';

const cli = fileURLToPath(new URL('../src/cli.js', import.meta.url));
const fixture = new URL('./fixtures/abrupt-server.js', import.meta.url);
const posix = { skip: process.platform === 'win32' };

async function until(check) {
  const deadline = Date.now() + 10000;
  while (!check()) {
    assert.ok(Date.now() < deadline, 'Timed out waiting for ' + check);
    await delay(10);
  }
}

async function start(t, scenario) {
  const cwd = mkdtempSync(join(tmpdir(), 'soft-landing-abrupt-'));
  const file = name => join(cwd, name);
  const read = name => readFileSync(file(name), 'utf8');
  writeFileSync(file('app-server'), 'import(' + JSON.stringify(fixture.href) + ');\n');
  const env = { CODEX_BIN: process.execPath, TEST_SCENARIO: scenario, HOME: cwd, USERPROFILE: cwd, CODEX_HOME: cwd };
  const options = { cwd, env, windowsHide: true, timeout: 10000, killSignal: 'SIGKILL' };
  const args = (command, ...extra) => [cli, command, '--cwd', cwd, ...extra];
  const child = spawn(process.execPath, args('start', '--prompt', 'Review the draft'), options);
  const closed = once(child, 'close');
  t.after(async () => {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    await closed;
    rmSync(cwd, { force: true, recursive: true });
  });
  let output = '';
  for (const pipe of [child.stdout, child.stderr]) pipe.on('data', data => { output += data; });
  await until(() => output.includes('[Checkpoint saved]') || child.exitCode !== null);
  const id = output.match(/Run: ([\w-]+)/)?.[1];
  assert.ok(id, output);
  const state = () => JSON.parse(read('.soft-landing/runs/' + id + '/state.json'));
  function run(command, ...extra) {
    const result = spawnSync(process.execPath, args(command, ...extra), { ...options, encoding: 'utf8' });
    assert.ifError(result.error);
    return result;
  }
  function resume(...extra) {
    const result = run('resume', '--run', id, ...extra);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(state().status, 'turn-completed');
    return JSON.parse(read('resume-input.txt').split('\n')[1]);
  }
  return { child, closed, id, file, read, state, run, resume, env, output: () => output };
}

test('the CLI stops without recreating private records after a project cleanup', async t => {
  const { closed, id, file, read, output } = await start(t, 'moved-records');
  const saved = 'saved/runs/' + id + '/state.json';
  // The checkpoint notification can precede the final state write. Move the
  // folder while the controller is waiting for the server to accept a warning.
  await until(() => existsSync(file('steering')));
  renameSync(file('.soft-landing'), file('saved'));
  const before = read(saved);
  writeFileSync(file('continue.txt'), '');
  const [code, signal] = await closed;
  assert.equal(signal, null);
  assert.notEqual(code, 0, output());
  assert.match(output(), /lock ownership changed/);
  assert.doesNotMatch(output(), /turn-completed/);
  assert.equal(existsSync(file('.soft-landing')), false);
  assert.equal(read(saved), before);
});

function checkRecovery({ id, run, resume, env, file, state }) {
  const denied = state();
  const retry = run('resume', '--run', id);
  assert.equal(existsSync(file('resume-input.txt')), false, 'null permission must not start a turn');
  assert.equal(retry.status, 1, retry.stderr);
  assert.match(retry.stderr, /No safe start/);
  assert.equal(denied.monitor.ordinaryUsageBlocked, true);
  assert.equal(state().monitor.ordinaryUsageBlocked, true);
  assert.equal(state().pendingResumePrompt, denied.pendingResumePrompt);
  env.RECOVERED = '1';
  resume();
  assert.equal(state().monitor.ordinaryUsageBlocked, false);
}

test('a denial after completion in the same server write blocks resume until a full read confirms recovery', async t => {
  const task = await start(t, 'late-denial');
  assert.deepEqual(await task.closed, [0, null]);
  assert.equal(task.state().status, 'turn-completed');
  checkRecovery(task);
});

test('a load error after quota recovery replaces the old budget hold in offline review', async t => {
  const { closed, env, id, run, state, resume } = await start(t, 'late-denial');
  assert.deepEqual(await closed, [0, null]);
  const held = run('resume', '--run', id, '--prompt', 'Preserve my edit.');
  assert.equal(held.status, 1, held.stderr);
  assert.equal(state().status, 'waiting-for-budget');
  env.RECOVERED = env.ARCHIVED = '1';
  const failed = run('resume', '--run', id);
  assert.equal(failed.status, 1);
  assert.equal(failed.stderr.split('Restore the archived thread first.').length, 2);
  const summary = run('status', '--run', id, '--summary');
  assert.match(summary.stdout, /Status: needs-attention/);
  assert.match(summary.stdout, /Error: Restore the archived thread first/);
  assert.doesNotMatch(summary.stdout, /Blocked at that check|Quota unknown/);
  assert.equal(state().threadId, 'saved');
  assert.equal(state().pendingResumePrompt, 'Preserve my edit.');
  delete env.ARCHIVED;
  resume();
  assert.equal(state().error, null);
});

test('Ctrl+C during the first resume quota read preserves both the denial and pending guidance', posix, async t => {
  const task = await start(t, 'complete');
  assert.deepEqual(await task.closed, [0, null]);
  const { env, file, id, run, state, read } = task;
  // Observe the CLI's actual pipe after its RPC listener. A marker from the
  // server alone could race the controller reading the denial.
  writeFileSync(file('interrupt.mjs'), `
    import { subscribe } from 'node:diagnostics_channel';
    import { createInterface } from 'node:readline';
    subscribe('child_process', ({ process: child }) => child.once('spawn', () => {
      if (!child.spawnargs.includes('app-server')) return;
      createInterface({ input: child.stdout }).on('line', line => {
        if (JSON.parse(line).params?.ordinaryUsageAllowed === false) process.kill(process.pid, 'SIGINT');
      });
    }));
  `);
  env.NODE_OPTIONS = '--import=./interrupt.mjs';
  env.HOLD_READ = '1';
  const guidance = 'Keep the original title.';
  const stopped = run('resume', '--run', id, '--prompt', guidance);
  assert.equal(stopped.status, 1, stopped.stderr);
  assert.match(stopped.stderr, /Stopped before turn start/);
  assert.equal(state().pendingResumePrompt, guidance);
  assert.equal(state().unconfirmedResumePrompt, undefined);
  delete env.NODE_OPTIONS;
  delete env.HOLD_READ;
  checkRecovery(task);
  assert.match(read('resume-input.txt'), /User continuation: Keep the original title\./);
});

test('a billing change in the same write as an explicit start rejection leaves guidance pending', async t => {
  const { closed, env, id, run, state, resume, read } = await start(t, 'complete');
  assert.deepEqual(await closed, [0, null]);
  env.REJECT_START = 'billing';
  const guidance = 'Check the title.';
  const rejected = run('resume', '--run', id, '--prompt', guidance);
  assert.equal(rejected.status, 2, rejected.stderr);
  // A pipe can split the write after the rejection. Either cause should
  // leave the definitely undelivered instruction ready for a manual retry.
  assert.match(rejected.stderr, /ChatGPT billing|Continuation rejected/);
  assert.equal(state().pendingResumePrompt, guidance);
  assert.equal(state().unconfirmedResumePrompt, undefined);
  assert.equal(state().lastTurnCheckpointSaved, true);
  delete env.REJECT_START;
  resume();
  assert.match(read('resume-input.txt'), /User continuation: Check the title\./);
});

test('a rejected continuation leaves the previous handoff and checkpoint facts available for retry', async t => {
  const { closed, state, run, read, resume, id, env } = await start(t, 'reject');
  assert.deepEqual(await closed, [2, null]);
  const before = state();
  assert.match(before.needsAttention, /without a confirmed handoff/);
  assert.equal(before.lastTurnCheckpointSaved, true);
  env.REJECT_START = '1';
  const rejected = run('resume', '--run', id, '--prompt', 'Keep the original title.');
  assert.equal(rejected.status, 2, rejected.stderr);
  assert.match(state().error, /Continuation rejected/);
  assert.equal(state().pendingResumePrompt, 'Keep the original title.');
  assert.equal(state().unconfirmedResumePrompt, undefined);
  delete env.REJECT_START;
  const handoff = resume();
  assert.match(read('resume-input.txt'), /User continuation: Keep the original title\./);
  assert.equal(handoff.needsAttention, before.needsAttention);
  assert.equal(handoff.lastTurnCheckpointSaved, true);
  assert.deepEqual(handoff.checkpoint, before.checkpoint);
});

test('a lost turn receipt carries guidance as unconfirmed evidence, never as a fresh request', async t => {
  const { closed, state, run, read, resume, id, env } = await start(t, 'reject');
  await closed;
  env.LOSE_RECEIPT = '1';
  const guidance = 'Record the review once. Keep the title.';
  assert.equal(run('resume', '--run', id, '--prompt', guidance).status, 2);
  assert.equal(state().pendingResumePrompt, undefined);
  assert.equal(state().unconfirmedResumePrompt, guidance);
  assert.equal(read('receipt.txt'), 'recorded\n');
  assert.match(run('status', '--run', id, '--summary').stdout, /Unconfirmed guidance: Record the review/);
  delete env.LOSE_RECEIPT;
  assert.equal(resume().unconfirmedResumePrompt, guidance);
  const prompt = read('resume-input.txt');
  assert.ok(prompt.includes('.soft-landing/runs/' + id + '/events.jsonl'));
  assert.match(prompt, /Respect its restrictions/);
  assert.doesNotMatch(prompt, /User continuation: Record the review/);
  assert.equal(state().unconfirmedResumePrompt, guidance);
  assert.equal(state().priorGuidance, undefined);
  const later = 'Review the footnotes.';
  assert.equal(resume('--prompt', later).unconfirmedResumePrompt, guidance);
  assert.equal(state().priorGuidance, later);
  assert.equal(state().unconfirmedResumePrompt, guidance);
  assert.equal(read('receipt.txt'), 'recorded\n');
});

async function checkHardKill(t, scenario) {
  const { child, closed, state, file, read, run, resume } = await start(t, scenario);
  // Windows can terminate the app-server with the controller. Wait for the
  // full write in that case, and exercise the later pipe-close write on POSIX.
  if (scenario === 'crash-after-receipt') {
    await until(() => existsSync(file('receipt.txt')) && read('receipt.txt') === 'recorded\n');
  } else assert.equal(existsSync(file('receipt.txt')), false);
  const lock = '.soft-landing/controller.lock';
  const { pid, childPid } = JSON.parse(read(lock));
  assert.equal(pid, child.pid);
  assert.equal(alive(childPid), true);
  assert.equal(child.kill('SIGKILL'), true);
  assert.deepEqual(await closed, [null, 'SIGKILL']);
  await until(() => !alive(childPid));
  assert.equal(read('receipt.txt'), 'recorded\n');
  assert.deepEqual(state().tools, {});
  assert.equal(existsSync(file(lock)), true);
  const unlocked = run('unlock');
  assert.equal(unlocked.status, 0, unlocked.stderr);
  assert.equal(existsSync(file(lock)), false);
  const handoff = resume();
  assert.equal(handoff.uncertainTools.review?.status, 'outcome-unknown');
  assert.equal(handoff.uncertainTools.review.command, 'record receipt');
  assert.equal(handoff.toolActivitySinceCheckpoint, true);
  assert.equal(read('receipt.txt'), 'recorded\n');
}

test('after a hard kill, resume reports an unfinished command found only in the interrupted turn history',
  t => checkHardKill(t, 'crash-after-receipt'));

test('resume also recovers a command that writes after a hard kill of the controller', posix,
  t => checkHardKill(t, 'crash'));

test('Ctrl+C during shutdown keeps the workspace locked until the app-server exits, then releases it', posix, async t => {
  const { child, closed, state, file, read } = await start(t, 'shutdown');
  await until(() => existsSync(file('closing')));
  const lock = '.soft-landing/controller.lock';
  const { childPid } = JSON.parse(read(lock));
  assert.equal(child.kill('SIGINT'), true);
  assert.equal(alive(childPid), true);
  assert.equal(existsSync(file(lock)), true);
  writeFileSync(file('allow-exit'), '');
  assert.deepEqual(await closed, [0, null]);
  assert.equal(alive(childPid), false);
  assert.equal(existsSync(file(lock)), false);
  assert.equal(state().status, 'turn-completed');
});

for (const scenario of ['interrupt', 'interrupt-failed']) {
  test('a second Ctrl+C preserves uncertain effects on resume: ' + scenario, posix, async t => {
    const { child, closed, state, file, read, run, id, resume } = await start(t, scenario);
    await until(() => state().tools.review);
    assert.equal(child.kill('SIGINT'), true);
    await until(() => existsSync(file('steering')));
    assert.equal(child.kill('SIGINT'), true);
    assert.deepEqual(await closed, [2, null]);
    const stopped = state();
    assert.equal(stopped.status, 'interrupted');
    if (scenario === 'interrupt-failed') {
      assert.equal(stopped.tools.review.status, 'failed');
      assert.equal(stopped.tools.review.exitCode, 130);
      assert.equal(stopped.tools.review.interruptRequested, true);
      assert.equal(read('receipt.txt'), 'recorded\n');
      const summary = run('status', '--run', id, '--summary');
      assert.equal(summary.status, 0, summary.stderr);
      assert.match(summary.stdout, /Failed .*130.*possible partial effects.*verify before repeating.*record receipt/i);
      assert.deepEqual(state(), stopped);
    } else assert.equal(stopped.tools.review.status, 'outcome-unknown');
    assert.deepEqual(stopped.warnings.map(w => w.status), ['accepted']);
    assert.equal(existsSync(file('.soft-landing/controller.lock')), false);
    writeFileSync(file('draft.md'), 'edited\n');
    const handoff = resume();
    assert.equal(handoff.uncertainTools.review.command, 'record receipt');
    if (scenario === 'interrupt-failed') {
      assert.equal(handoff.uncertainTools.review.status, 'failed');
      assert.equal(handoff.uncertainTools.review.exitCode, 130);
      assert.equal(handoff.uncertainTools.review.possiblePartialEffects, true);
      assert.match(read('resume-input.txt'), /verify .*before repeating/i);
      assert.deepEqual(state().tools.review, stopped.tools.review);
    }
    assert.notEqual(handoff.inspection.files['draft.md'].sha256, stopped.checkpoint.actualState.files['draft.md'].sha256);
    assert.equal(read('receipt.txt'), 'recorded\n');
  });
}
