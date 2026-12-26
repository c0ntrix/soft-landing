import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { parseAgentMessage } from '#app/checkpoints.js';
import { agentText, liveQuota, plain, quotaNotice, shortGoal, statusRow, taskPreview, taskResult } from '#app/terminal.js';

test('only trusted menu labels get color and plain terminals keep the same text', () => {
  const moduleUrl = new URL(import.meta.resolve('#app/terminal.js'));
  const preview = (settings, tty = true) => {
    const result = spawnSync(process.execPath, ['--input-type=module', '-e', `
      import { taskPreview } from ${JSON.stringify(moduleUrl.href)};
      process.stdout.isTTY = ${tty};
      process.stdout.hasColors = () => true;
      const state = {
        status: 'paused', goal: '\\x1b[31mReview\\x1b[0m', lastTurnCheckpointSaved: true,
        tools: { r: { status: 'outcome-unknown', command: 'request\\x1b[2J review' } },
        checkpoint: { nextStep: 'Check the review.' },
      };
      console.log(taskPreview(state));
    `], { encoding: 'utf8', windowsHide: true, timeout: 10000,
      env: { SystemRoot: process.env.SystemRoot || '', TERM: 'xterm-256color', ...settings } });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout;
  };
  const rich = preview({});
  assert.match(rich, /\x1b\[36mPaused/);
  assert.match(rich, /\x1b\[33mUnconfirmed/);
  assert.doesNotMatch(rich, /\x1b\[(31m|2J)/);
  assert.match(plain(rich), /Paused +Review\n/);
  assert.match(plain(rich), /Unconfirmed request review/);
  for (const settings of [{ NO_COLOR: '1' }, { TERM: 'dumb' }, { FORCE_COLOR: '0' }]) {
    assert.equal(preview(settings), plain(rich));
  }
  assert.equal(preview({ FORCE_COLOR: '1' }, false), plain(rich));
});

test('goal previews fit terminal cells without breaking graphemes', () => {
  for (const glyph of ['界', '。', 'ア', 'ㄅ', '한', 'Ａ', '👩🏿‍💻', '🏳️‍🌈', '🇯🇵', '❤️']) {
    assert.equal(shortGoal({ goal: glyph.repeat(2) }, 4), glyph.repeat(2));
    assert.equal(shortGoal({ goal: glyph.repeat(100) }, 6), glyph.repeat(2) + '…');
  }
  assert.equal(shortGoal({ goal: 'Cafe\u0301 noir' }, 5), 'Cafe\u0301…');
  assert.equal(shortGoal({ goal: 'A界B' }, 3), 'A…');
  assert.equal(shortGoal({ goal: '界' }, 1), '…');
  assert.equal(shortGoal({ goal: '界' }, 0), '');
});

test('goal previews clean controls before measuring and preserve exact fits', () => {
  const run = { goal: ' \x1b[31mReview\x1b[0m\t\r\n\u202ethe draft\x07 ' };
  assert.equal(shortGoal(run, 16), 'Review the draft');
  assert.equal(shortGoal(run, 8), 'Review…');
  assert.equal(shortGoal({ error: 'Cannot read' }, 6), 'Canno…');
  assert.equal(shortGoal({ id: 'task-01' }, 7), 'task-01');
});

test('terminal status keeps the full ID and fits the goal to the available space', () => {
  const run = { id: 'portable-' + 'a'.repeat(36), at: '2026-03-01T10:00:00Z', status: 'running', goal: '界'.repeat(100) };
  for (const columns of [48, 80, 120]) {
    const text = statusRow(run, columns);
    assert.ok(text.startsWith(run.id));
    assert.match(text, /Running at last save\s+界+…$/);
    const lines = text.split('\n');
    assert.equal(lines.length, columns === 120 ? 1 : 2);
    for (const line of lines) assert.ok(line.replaceAll('界', 'xx').length < columns, line);
  }
});

test('agent messages keep prose and code without replaying checkpoint transport or terminal controls', () => {
  const block = '<soft-landing-checkpoint>\n{"goal":"do not display"}\n</soft-landing-checkpoint>';
  const message = 'Done.\r\n\x1b[31mTests passed.\x1b[0m\n' + block + '\nUse `status` to check.\n' + block;
  assert.equal(agentText(parseAgentMessage(message).text), 'Done.\nTests passed.\n\nUse `status` to check.');
  assert.equal(agentText(parseAgentMessage('```json\n' + block + '\n```').text), '');
  assert.equal(plain('a\r\x07\u202eb\u2066c\x1b[2J'), 'abc');
});

test('quota output distinguishes windows, warnings and user-initiated pauses', () => {
  const weekly = { key: 'main/primary', remaining: 10.200000000000003, windowDurationMins: 10080, resetsAt: 1800000000 };
  const full = { ...weekly, key: 'second/primary', remaining: 79, resetsAt: null };
  const result = { windows: [weekly, full], issues: [] };
  const text = liveQuota(result);
  assert.match(text, /Weekly window \(main\/primary\).*10\.2% remaining.*Resets .*local time/);
  assert.match(text, /second\/primary.*79% remaining.*Reset time unknown/);
  assert.match(quotaNotice({ handoff: true, warnings: [weekly] }, result), /Weekly window.*10\.2% remaining.*Pause requested/);
  assert.match(quotaNotice({ handoff: false, warnings: [full] }, result), /79% remaining.*Checkpoint requested/);
  assert.match(quotaNotice({ handoff: true, warnings: [{ key: 'user' }] }), /Ctrl\+C.*Pause requested/);
  assert.match(quotaNotice({ handoff: true, warnings: [{ key: 'data', reason: 'Quota stale' }] }), /Quota stale.*Pause requested/);
});

test('completed turns do not suggest a restart and an outdated checkpoint is never presented as current', () => {
  const state = { id: 'example', status: 'turn-completed', lastTurnCheckpointSaved: true, checkpoint: { nextStep: 'Review the draft.' } };
  assert.equal(taskResult(state, true), 'Turn completed');
  assert.doesNotMatch(taskResult(state, false), /resume|Review the draft/);
  state.status = 'paused';
  assert.match(taskResult(state, true), /Paused\nNext step: Review the draft\.\nChoose 4/);
  state.toolActivitySinceCheckpoint = true;
  state.tools = { a: { status: 'outcome-unknown' } };
  assert.match(taskResult(state, true), /Tools ran after.*\nUnconfirmed actions: 1/);
  assert.doesNotMatch(taskResult(state, true), /Review the draft/);
});

test('a saved retry is never the recommended next step while the outcome is uncertain', () => {
  const checkpoint = { nextStep: 'Run issue.cjs again.' };
  for (const observation of [
    { tools: { first: { type: 'commandExecution', command: 'issue.cjs', status: 'failed', exitCode: 124 } } },
    { tools: { first: { type: 'commandExecution', status: 'outcome-unknown' } } },
    { unconfirmedResumePrompt: 'Already requested.' },
    { warnings: [{ status: 'delivery-outcome-unknown' }] },
    { checkpoint: { ...checkpoint, uncertain: ['Check for a receipt.'] } },
  ]) {
    const state = { status: 'paused', lastTurnCheckpointSaved: true, checkpoint, ...observation };
    const preview = taskPreview(state, []);
    assert.match(preview, /Saved step +Run issue\.cjs again\./);
    assert.match(preview, /Next +Verify before retrying\.$/);
    for (const menu of [false, true]) assert.doesNotMatch(taskResult(state, menu), /Run issue\.cjs again/);
  }
});

test('a changed, missing or unchecked file takes priority over the saved plan even without tool history', () => {
  const checkpoint = { nextStep: 'Append the changelog entry.' };
  for (const task of [{ kind: 'portable', status: 'saved' }, { status: 'paused', lastTurnCheckpointSaved: true }]) {
    const preview = status => taskPreview({ ...task, checkpoint }, [{ file: 'CHANGELOG.md', status }]);
    for (const status of ['changed', 'missing', 'unchecked']) {
      const text = preview(status);
      assert.match(text, /Saved step +Append the changelog entry\./);
      assert.match(text, /Next +Check the listed files before following the saved step\.$/);
    }
    if (task.kind === 'portable') {
      for (const text of [preview('unchanged'), taskPreview({ ...task, checkpoint }, [])]) {
        assert.match(text, /Saved step +Append the changelog entry\./);
        assert.match(text, /Next +Verify the last action\.$/);
      }
    } else assert.match(preview('unchanged'), /Next +Append the changelog entry\.$/);
  }
});
