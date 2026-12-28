import { RunStore } from '#app/store.js';
import { checkpointTools, sharePreview } from '#app/portable.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const cli = fileURLToPath(new URL('../src/cli.js', import.meta.url));
const fixture = new URL('./fixtures/continuation-server.js', import.meta.url);

for (const [gate, option] of [
  ['initialize', '--prompt'], ['account/read', '--prompt-file'],
  ['initial', '--prompt'], ['scoped', '--prompt-file'],
]) {
  const rejected = gate === 'initialize' || gate === 'account/read';
  const failure = rejected ? `a rejected ${gate} request` : `a blocked ${gate} quota check`;
  test(`resume keeps ${option} through ${failure}`, t => {
    const cwd = mkdtempSync(join(tmpdir(), 'soft-landing-continuation-'));
    t.after(() => rmSync(cwd, { force: true, recursive: true }));
    // Node executes this local script for the CLI's literal app-server argument.
    writeFileSync(join(cwd, 'app-server'), 'import(' + JSON.stringify(fixture.href) + ');\n');
    function run(command, args, block = '') {
      const result = spawnSync(process.execPath, [cli, command, '--cwd', cwd, ...args], {
        cwd, encoding: 'utf8', windowsHide: true, timeout: 10000,
        env: { CODEX_BIN: command === 'status' ? join(cwd, 'offline') : process.execPath,
          TEST_BLOCK: block, SystemRoot: process.env.SystemRoot || '' },
      });
      assert.ifError(result.error);
      assert.equal(result.status, block ? 1 : 0, result.stderr);
      if (block && rejected) {
        assert.ok(result.stderr.includes('Rejected ' + gate), result.stderr);
        assert.doesNotMatch(result.stdout + result.stderr, /Leave chapter two untouched/);
      }
      return result.stdout;
    }

    run('start', ['--prompt', 'Revise both chapters.']);
    const [paused] = JSON.parse(run('status', ['--json']));
    assert.equal(paused.status, 'paused');
    const selected = ['--run', paused.id];
    const status = () => JSON.parse(run('status', [...selected, '--json']));
    const turns = () => readFileSync(join(cwd, 'turns.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
    const guidance = 'Leave chapter two untouched. If this is the final edition:\n\nKeep the title.';
    const file = join(cwd, 'new guidance.md');
    if (option === '--prompt-file') writeFileSync(file, guidance);
    run('resume', [...selected, option, option === '--prompt-file' ? file : guidance], gate);
    if (option === '--prompt-file') rmSync(file);
    assert.equal(turns().length, 1, 'a blocked resume must not start a turn');
    const waiting = status();
    assert.equal(waiting.status, rejected ? 'paused' : 'waiting-for-budget');
    assert.equal(waiting.pendingResumePrompt, guidance);
    assert.ok(run('status', [...selected, '--summary']).includes(guidance));

    if (gate === 'initial') {
      run('resume', [...selected, option, guidance], gate);
      // The last paragraph of the conditional is now an unconditional
      // instruction. A retry of that exact instruction should only count once.
      for (let i = 0; i < 2; i++) run('resume', [...selected, option, 'Keep the title.'], gate);
      assert.equal(status().pendingResumePrompt, guidance + '\n\nKeep the title.');
    }
    run('resume', selected);
    const inputs = turns();
    assert.equal(inputs.length, 2);
    assert.ok(inputs[1].includes('User continuation: ' + guidance));
    assert.equal(inputs[1].split(guidance).length, 2, 'guidance must be delivered exactly once');
    if (gate === 'initial') assert.ok(inputs[1].includes(guidance + '\n\nKeep the title.'));
    assert.ok(status().pendingResumePrompt == null);
    // The resumed turn ended without a checkpoint. Preserve scope on a
    // later attempt without replaying the instruction as a new request.
    assert.ok(status().priorGuidance.startsWith(guidance));
    assert.ok(run('status', [...selected, '--summary']).includes('Earlier guidance: ' + guidance));
    run('resume', [...selected, '--prompt', 'Proofread the introduction.']);
    const later = turns()[2].split('\n');
    assert.ok(JSON.parse(later[1]).priorGuidance.startsWith(guidance));
    assert.equal(later[2], 'User continuation: Proofread the introduction.');
    assert.ok(status().priorGuidance.endsWith('Proofread the introduction.'));
  });
}

function continuationCli(t) {
  const cwd = mkdtempSync(join(tmpdir(), 'soft-landing-history-'));
  t.after(() => rmSync(cwd, { force: true, recursive: true }));
  writeFileSync(join(cwd, 'app-server'), 'import(' + JSON.stringify(fixture.href) + ');\n');
  const env = { CODEX_BIN: process.execPath, SystemRoot: process.env.SystemRoot || '' };
  function run(command, ...args) {
    const result = spawnSync(process.execPath, [cli, command, '--cwd', cwd, ...args], {
      cwd, env, encoding: 'utf8', windowsHide: true, timeout: 10000,
    });
    assert.ifError(result.error);
    assert.equal(result.status, env.TEST_BLOCK ? 1 : 0, result.stderr);
    return result.stdout;
  }
  return { cwd, env, run };
}

test('CLI resume preserves a historical submission despite an earlier shell receipt with the same ID', t => {
  const { cwd, env, run } = continuationCli(t);
  const shell = { id: 'shared', type: 'commandExecution', command: 'read draft', status: 'completed', exitCode: 0 };
  env.TEST_ITEM = JSON.stringify(shell);
  run('start', '--prompt', 'Revise both chapters.');
  delete env.TEST_ITEM;
  const [{ id }] = JSON.parse(run('status', '--json'));
  const store = new RunStore(cwd, id);
  const original = store.load().tools.shared;
  assert.equal(original.status, 'completed');
  run('resume', '--run', id);
  const second = store.load().lastTurnId;
  const before = sharePreview(cwd, id);
  assert.equal(before.review.managed.unconfirmedActions, 0);
  const submission = { id: shell.id, type: 'mcpToolCall', server: 'private', tool: 'submit', status: 'failed' };
  env.TEST_HISTORY = JSON.stringify([
    { id: 'first', status: 'completed', items: [shell] },
    { id: second, status: 'completed', itemsView: 'full', items: [submission] },
  ]);
  // The first resume inspects history but cannot dispatch. Replaying the
  // same history after quota recovers must not duplicate the warning.
  env.TEST_BLOCK = 'scoped';
  run('resume', '--run', id);
  delete env.TEST_BLOCK;
  const saved = store.load().tools;
  assert.equal(Object.keys(saved).length, 2);
  assert.deepEqual(saved.shared, original);
  const action = Object.values(saved).find(item => item.type === 'mcpToolCall');
  assert.equal(action.recoveredFromTurn, second);
  assert.equal(action.status, 'outcome-unknown');
  assert.equal(action.historyStatus, 'failed');
  assert.match(run('status', '--run', id, '--summary'), /possible partial effects.*private \/ submit/);
  run('resume', '--run', id);
  assert.deepEqual(store.load().tools, saved);
  const input = JSON.parse(readFileSync(join(cwd, 'turns.jsonl'), 'utf8').trim().split('\n').at(-1));
  assert.deepEqual(Object.values(JSON.parse(input.split('\n')[1]).uncertainTools),
    [{ ...action, possiblePartialEffects: true }]);
  assert.throws(() => checkpointTools(cwd, before.args[1]), /shared save changed/);
  const after = sharePreview(cwd, id);
  assert.equal(after.review.managed.unconfirmedActions, 1);
  assert.doesNotMatch(JSON.stringify(after), /private|submit/);
});

for (const [label, itemsView, missing] of [
  ['empty', 'full', true], ['tools only', 'full', true], ['matching', 'full', false],
  ['unloaded', 'notLoaded', false], ['partial', 'summary', false], ['legacy', undefined, false],
]) {
  test('CLI resume checks the saved checkpoint against history: ' + label, t => {
    const { cwd, env, run } = continuationCli(t);
    run('start', '--prompt', 'Revise both chapters.');
    const [{ id }] = JSON.parse(run('status', '--json'));
    const store = new RunStore(cwd, id);
    const { checkpoint, lastTurnId, lastTurnCheckpointSaved } = store.load();
    assert.equal(lastTurnCheckpointSaved, true);
    const before = sharePreview(cwd, id);
    const { goal, completed, files, tests, open, uncertain, nextStep } = checkpoint;
    const notes = JSON.stringify({ goal, completed, files, tests, open, uncertain, nextStep });
    const items = [];
    if (label === 'tools only') items.push({ type: 'webSearch', id: 'search' });
    if (label === 'matching') items.push({ type: 'agentMessage', id: 'pause',
      text: '<soft-landing-checkpoint>' + notes + '</soft-landing-checkpoint>' });
    env.TEST_HISTORY = JSON.stringify([{ id: lastTurnId, status: 'completed', itemsView, items }]);
    // Stop after history inspection so a new turn cannot replace the save.
    env.TEST_BLOCK = 'scoped';
    run('resume', '--run', id);
    delete env.TEST_BLOCK;
    const state = store.load();
    assert.deepEqual(state.checkpoint, checkpoint);
    const warning = /save in Codex history differs/;
    assert.equal(warning.test(state.needsAttention), missing);
    assert.equal(warning.test(run('status', '--run', id, '--summary')), missing);
    if (missing) {
      assert.throws(() => checkpointTools(cwd, before.args[1]), /shared save changed/);
      run('resume', '--run', id);
      const input = JSON.parse(readFileSync(join(cwd, 'turns.jsonl'), 'utf8').trim().split('\n').at(-1));
      assert.match(JSON.parse(input.split('\n')[1]).needsAttention, warning);
    } else checkpointTools(cwd, before.args[1]);
  });
}
