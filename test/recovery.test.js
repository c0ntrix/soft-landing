import test from 'node:test';
import assert from 'node:assert/strict';
import { continuationPrompt, observeTool, recoverActions } from '../src/recovery.js';
import { formatRunSummary } from '../src/runs.js';
import { taskPreview } from '../src/terminal.js';

test('a long list of unconfirmed commands stays inspectable without crowding out the actual task', () => {
  const state = { id: 'notes', goal: 'Verify the notes.', tools: {}, pendingResumePrompt: 'Keep both files.' };
  for (let i = 0; i < 64; i++) {
    observeTool(state, { id: 'action-' + i, type: 'commandExecution', command: 'record ' + '長'.repeat(8000) });
  }
  const prompt = continuationPrompt(state);
  const facts = JSON.parse(prompt.split('\n')[1]);
  assert.equal(facts.originalGoal, state.goal);
  assert.ok(facts.uncertainTools['action-0'].commandTruncated);
  assert.equal(Object.keys(facts.uncertainTools).length + facts.omittedUncertainTools, 64);
  assert.match(prompt, /User continuation: Keep both files/);
  assert.match(prompt, /\.soft-landing\/runs\/notes\/state.json/);
  assert.ok(Buffer.byteLength(prompt) < 18_000);
  for (const text of [formatRunSummary(state), taskPreview(process.cwd(), state)]) {
    assert.match(text, /8 of 64 unconfirmed actions/);
    assert.match(text, /\.soft-landing\/runs\/notes\/state.json/);
    assert.match(text, /action-0/);
    assert.match(text, /action-1/);
    assert.ok(text.length < 4000);
  }
  assert.equal(state.tools['action-63'].command.length, 8007);
});

test('file and remote tool identities survive recovery without embedding the patch or tool arguments', () => {
  const state = { id: 'draft', lastTurnId: 'old', tools: {}, historyIncomplete: true };
  recoverActions(state, [{ id: 'old', items: [
    { type: 'fileChange', id: '__proto__', changes: [{ path: 'chapter-two.txt', diff: 'private' }] },
    { type: 'mcpToolCall', id: 'report', server: 'local', tool: 'record', arguments: { key: 'private' } },
  ] }]);
  assert.equal(Object.getPrototypeOf(state.tools), Object.prototype);
  assert.equal(state.historyIncomplete, undefined);
  for (const text of [formatRunSummary(state), taskPreview(process.cwd(), state), continuationPrompt(state)]) {
    assert.match(text, /Edit chapter-two.txt/);
    assert.match(text, /local \/ record/);
    assert.doesNotMatch(text, /private/);
  }
});

test('missing or partial history cannot confirm all interrupted actions were recovered', () => {
  for (const turns of [[], [{ id: 'other', items: [] }], [{ id: 'old', itemsView: 'notLoaded', items: [] }],
    [{ id: 'old', itemsView: 'summary', items: [] }]]) {
    const state = { id: 'run', tools: {}, historyIncomplete: true, lastTurnId: 'old' };
    recoverActions(state, turns);
    assert.match(continuationPrompt(state), /history for the interrupted turn is incomplete/);
    assert.match(formatRunSummary(state), /not been fully checked/);
    recoverActions(state, [{ id: 'old', itemsView: 'full', items: [] }]);
    assert.equal(state.historyIncomplete, undefined);
  }
});
