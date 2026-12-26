import test from 'node:test';
import assert from 'node:assert/strict';
import { agentText, liveQuota, plain, quotaNotice, taskResult } from '../src/terminal.js';

test('agent messages keep prose and code without replaying checkpoint transport or terminal controls', () => {
  const block = '<soft-landing-checkpoint>\n{"goal":"do not display"}\n</soft-landing-checkpoint>';
  const message = 'Done.\r\n\x1b[31mTests passed.\x1b[0m\n' + block + '\nUse `status` to check.\n' + block;
  assert.equal(agentText(message), 'Done.\nTests passed.\n\nUse `status` to check.');
  assert.equal(agentText('```json\n' + block + '\n```'), '');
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
