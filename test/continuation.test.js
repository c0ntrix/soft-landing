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
