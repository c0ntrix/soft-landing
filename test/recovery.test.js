import test from 'node:test';
import assert from 'node:assert/strict';
import { beginTurn, confirmTurn, continuationPrompt, observeTool, queueGuidance, readLegacyState, recoverActions } from '#app/recovery.js';
import { formatRunSummary } from '#app/runs.js';
import { taskPreview } from '#app/terminal.js';

test('only a changed or unverifiable saved branch prompts the agent to confirm before edits', () => {
  const prompt = (before, after) => continuationPrompt({
    tools: {}, checkpoint: { actualState: { head: 'abc', branchId: before } },
    resumeInspection: { head: 'abc', branchId: after },
  }).split('\n')[0];
  for (const [before, after] of [['one', 'two'], ['one', 'detached'], ['detached', 'one']]) {
    assert.match(prompt(before, after), /Git branch changed.*ask before editing.*Do not switch branches/);
  }
  assert.match(prompt('one', undefined), /Could not verify the saved Git branch.*ask before editing/);
  for (const [before, after] of [['one', 'one'], [undefined, 'two'], [undefined, undefined]]) {
    assert.doesNotMatch(prompt(before, after), /Git branch/);
  }
});

test('a rejected start restores the exact retry boundary and all earlier uncertainty', () => {
  const state = { lastTurnId: 'old', startPending: true, startAfterTurnId: 'old',
    unconfirmedResumePrompt: 'Publish one receipt.', pendingResumePrompt: 'Leave my edits.' };
  const paragraph = 'Keep the illustration.\n\nSkip pages 2–3.';
  queueGuidance(state, paragraph);
  const saved = structuredClone(state);
  const previous = beginTurn(state, 'other');
  assert.equal(state.startAfterTurnId, 'other');
  assert.equal(state.unconfirmedResumePrompt, saved.unconfirmedResumePrompt + '\n\n' + saved.pendingResumePrompt);
  Object.assign(state, previous);
  queueGuidance(state, paragraph);
  assert.deepEqual(JSON.parse(JSON.stringify(state)), saved);
  const retry = beginTurn(state, 'other');
  confirmTurn(state, retry);
  assert.equal(state.unconfirmedResumePrompt, saved.unconfirmedResumePrompt);
  assert.equal(state.priorGuidance, saved.pendingResumePrompt);
  assert.equal(state.pendingGuidanceStart, undefined);
});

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
  for (const text of [formatRunSummary(state), taskPreview(state)]) {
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
  for (const text of [formatRunSummary(state), taskPreview(state), continuationPrompt(state)]) {
    assert.match(text, /Edit chapter-two.txt/);
    assert.match(text, /local \/ record/);
    assert.doesNotMatch(text, /private/);
  }
});

test('new tool types remain uncertain after a crash while context markers leave the checkpoint intact', () => {
  const state = { lastTurnId: 'old', tools: {}, toolActivitySinceCheckpoint: false };
  const context = ['agentMessage', 'hookPrompt', 'contextCompaction', 'enteredReviewMode', 'functionCallOutput']
    .map(type => ({ id: 'action', type }));
  for (const item of context) assert.equal(observeTool(state, item), undefined);
  assert.equal(state.toolActivitySinceCheckpoint, false);
  const reads = ['imageView', 'webSearch', 'sleep'].map(type => ({ id: type, type }));
  const future = { type: 'futureAction', id: 'action', arguments: { secret: 'private' } };
  const records = recoverActions(state, [{ id: 'old', items: [...context, ...reads, future] }]);
  assert.deepEqual(records, [{ turnId: 'old', items: ['action'] }]);
  assert.equal(state.tools.action.status, 'outcome-unknown');
  assert.equal(state.tools.action.type, 'futureAction');
  assert.equal(state.toolActivitySinceCheckpoint, true);
  assert.doesNotMatch(continuationPrompt(state), /private/);
});

test('missing or partial history cannot confirm all interrupted actions were recovered', () => {
  for (const turns of [[], [{ id: 'other', items: [] }], [{ id: 'old', itemsView: 'notLoaded', items: [] }],
    [{ id: 'old', itemsView: 'summary', items: [] }], [{ id: 'old', items: [null] }]]) {
    const state = { id: 'run', tools: {}, historyIncomplete: true, lastTurnId: 'old' };
    recoverActions(state, turns);
    assert.match(continuationPrompt(state), /history for the interrupted turn is incomplete/);
    assert.match(formatRunSummary(state), /not been fully checked/);
    recoverActions(state, [{ id: 'old', itemsView: 'full', items: [] }]);
    assert.equal(state.historyIncomplete, undefined);
  }
});

test('unidentified gaps and ambiguous starts never select a different turn', () => {
  const turn = id => ({ id, items: [{ type: 'commandExecution', id, command: 'record ' + id }] });
  for (const [saved, turns] of [
    [{}, [turn('unrelated')]],
    [{ startPending: true, lastTurnId: 'old' }, [turn('old')]],
    [{ startPending: true, lastTurnId: 'old' }, [turn('old'), turn('one'), turn('two')]],
    [{ startPending: true, lastTurnId: 'old', startAfterTurnId: 'manual' }, [turn('old'), turn('manual')]],
    [{ startPending: true, lastTurnId: 'old' }, [turn('other')]],
  ]) {
    const state = { tools: {}, historyIncomplete: true, ...saved };
    recoverActions(state, turns);
    assert.deepEqual(state.tools, {});
    assert.equal(state.historyIncomplete, true);
    delete state.startPending;
    state.lastTurnId = 'later';
    recoverActions(state, [{ id: 'later', items: [] }]);
    assert.equal(state.historyIncomplete, true);
  }
});

test('checking the same thread again neither duplicates an action nor reopens a verified gap', () => {
  const state = { tools: {}, historyIncomplete: true, lastTurnId: 'old' };
  const action = { id: 'check', type: 'commandExecution', command: 'check' };
  const seen = { id: 'old', status: 'interrupted', items: [action] };
  recoverActions(state, [seen]);
  const verified = structuredClone(state);
  const manual = { id: 'manual', items: [{ ...action, id: 'other' }] };
  assert.deepEqual(recoverActions(state, [seen, manual]), []);
  recoverActions(state, [{ ...seen, itemsView: 'notLoaded', items: [] }, manual]);
  assert.deepEqual(state, verified);
});

test('a beta 1 retry can hide one lost start behind a budget hold', () => {
  const task = lastTurnId => readLegacyState({
    status: 'waiting-for-budget', threadId: 'thread', lastTurnId, tools: {}, monitor: { sent: {}, expected: {} },
  });
  const action = { id: 'receipt', type: 'commandExecution', command: 'request review' };
  const lost = { id: 'lost', items: [action], status: 'interrupted' };
  for (const previous of [undefined, 'prior']) {
    const history = previous ? [{ id: previous, items: [] }] : [];
    const normal = task(previous);
    recoverActions(normal, history);
    assert.equal(normal.historyIncomplete, undefined);
    const gap = task(previous);
    recoverActions(gap, [...history, { ...lost, itemsView: 'notLoaded', items: [] }]);
    assert.deepEqual(gap.incompleteTurnIds, ['lost']);
    recoverActions(gap, [...history, lost]);
    assert.equal(gap.historyIncomplete, undefined);
    assert.equal(gap.tools.receipt.recoveredFromTurn, 'lost');
    const direct = task(previous);
    recoverActions(direct, [...history, lost]);
    assert.equal(direct.tools.receipt.status, 'outcome-unknown');
    const ambiguous = task(previous);
    recoverActions(ambiguous, [...history, lost, { id: 'manual', items: [action] }]);
    assert.equal(ambiguous.historyIncomplete, true);
    assert.deepEqual(ambiguous.tools, {});
  }
});

test('a beta 1 pause needs a matching handoff receipt, not just a successful warning', () => {
  const warning = { turnId: 'last', status: 'accepted', acceptedTurnId: 'last', warnings: [{ severity: 'warning' }] };
  const handoff = { ...warning, warnings: [{ severity: 'handoff' }] };
  const paused = (warnings, mode = 'finish') => readLegacyState({
    status: 'paused', threadId: 'thread', lastTurnId: 'last', config: { mode }, warnings,
    monitor: { sent: {}, expected: {} },
  });
  for (const record of [{ status: 'rejected' }, { status: 'delivery-outcome-unknown' },
    { turnId: 'prior', acceptedTurnId: 'prior' }, { acceptedTurnId: 'other' }]) {
    const state = paused([warning, { ...handoff, ...record }]);
    assert.equal(state.status, 'needs-attention');
    assert.match(formatRunSummary(state), /without a confirmed handoff/);
  }
  assert.equal(paused([warning, handoff]).status, 'paused');
  assert.equal(paused([warning], 'pause').status, 'paused');
});

test('a later beta 1 quota hold cannot hide an unconfirmed pause', () => {
  const handoff = { turnId: 'last', status: 'rejected', warnings: [{ severity: 'handoff' }] };
  const accepted = { ...handoff, status: 'accepted', acceptedTurnId: 'last' };
  const retry = (warnings, mode = 'finish', journal = true) => readLegacyState({
    status: 'waiting-for-budget', threadId: 'thread', lastTurnId: 'last', config: { mode }, warnings,
    tools: {}, monitor: { sent: {}, expected: {} },
  }, () => journal && { type: 'turn/completed', data: { id: 'last', status: 'completed' } });
  const warning = { ...handoff, warnings: [{ severity: 'warning' }] };
  for (const task of [retry([handoff]), retry([handoff], 'finish', false), retry([warning], 'pause'),
    retry([{ ...accepted, acceptedTurnId: 'other' }]), retry([{ ...handoff, status: 'delivery-outcome-unknown' }])]) {
    assert.equal(task.status, 'waiting-for-budget');
    assert.match(formatRunSummary(task), /without a confirmed handoff/);
    assert.match(taskPreview(task, []), /without a confirmed handoff/);
    assert.match(continuationPrompt(task), /without a confirmed handoff/);
  }
  for (const records of [[], [warning], [accepted], [{ ...handoff, turnId: 'prior' }]]) {
    assert.equal(retry(records).needsAttention, undefined);
  }
});

test('saved interruption clues survive review without rewriting command outcomes', () => {
  const failed = { type: 'commandExecution', status: 'failed', command: 'record receipt' };
  for (const clue of [
    { exitCode: 124 }, { exitCode: 129 }, { exitCode: 130 }, { exitCode: 137 }, { exitCode: 139 },
    { exitCode: 141 }, { exitCode: 143 }, { exitCode: 159 }, { interruptRequested: true, exitCode: null },
    {}, { exitCode: 'unknown' }, { exitCode: 0 }, { exitCode: -15 },
  ]) {
    const state = { id: 'draft', status: 'waiting-for-budget', tools: { review: { ...failed, ...clue } } };
    const saved = structuredClone(state);
    for (const text of [formatRunSummary(state), taskPreview(state)]) {
      assert.match(text, /Failed.*possible partial effects.*Verify before repeating.*record receipt/);
    }
    const facts = JSON.parse(continuationPrompt(state).split('\n')[1]);
    assert.deepEqual(facts.uncertainTools.review, { ...saved.tools.review, possiblePartialEffects: true });
    assert.deepEqual(state, saved);
  }

  const state = { id: 'draft', tools: {
    success: { ...failed, status: 'completed', exitCode: 0 },
    ordinary: { ...failed, exitCode: 1 },
    fatal: { ...failed, exitCode: 128 },
    application: { ...failed, exitCode: 160 },
    read: { type: 'imageView', status: 'failed', exitCode: 130 },
    declined: { ...failed, status: 'declined' },
  } };
  assert.deepEqual(JSON.parse(continuationPrompt(state).split('\n')[1]).uncertainTools, {});
  for (const text of [formatRunSummary(state), taskPreview(state), continuationPrompt(state)]) {
    assert.doesNotMatch(text, /partial effects|record receipt/);
  }
});

test('beta 2 completion defaults and raw timeouts still need review after an upgrade', () => {
  // Beta 2 used "completed" if item/completed omitted the status, even on a signal exit.
  const command = { type: 'commandExecution', status: 'completed' };
  const state = { id: 'draft', tools: {
    interrupted: { ...command, command: 'write receipt', exitCode: 130 },
    timeout: { type: 'mcpToolCall', status: 'timedOut', target: 'example / create' },
    success: { ...command, command: 'read receipt', exitCode: 0 },
    ordinary: { ...command, command: 'grep', exitCode: 1 },
  } };
  const saved = structuredClone(state);
  for (const text of [formatRunSummary(state), taskPreview(state)]) {
    assert.match(text, /exit 130.*possible partial effects.*write receipt/);
    assert.match(text, /example \/ create/);
    assert.doesNotMatch(text, /read receipt|grep/);
  }
  assert.deepEqual(JSON.parse(continuationPrompt(state).split('\n')[1]).uncertainTools, {
    interrupted: { ...saved.tools.interrupted, possiblePartialEffects: true },
    timeout: saved.tools.timeout,
  });
  assert.deepEqual(state, saved);
});

test('history-only failures retain their source and possible partial effects', () => {
  const state = { id: 'draft', lastTurnId: 'old', tools: {} };
  const item = { id: 'write', type: 'commandExecution', status: 'failed', exitCode: 143, command: 'record receipt' };
  recoverActions(state, [{ id: 'old', status: 'interrupted', items: [item] }]);
  const { write } = JSON.parse(continuationPrompt(state).split('\n')[1]).uncertainTools;
  assert.equal(write.status, 'outcome-unknown');
  assert.equal(write.historyStatus, 'failed');
  assert.equal(write.recoveredFromTurn, 'old');
  assert.equal(write.possiblePartialEffects, true);
  assert.match(formatRunSummary(state), /Failed .*143.*possible partial effects.*record receipt/);
});

test('interrupted starts recover paths and exit details without treating history as a receipt', () => {
  const state = { id: 'run', lastTurnId: 'old', tools: {} };
  const edit = { id: 'edit', type: 'fileChange', changes: [] };
  const image = { id: 'image', type: 'imageGeneration', savedPath: null };
  const shell = { id: 'shell', type: 'commandExecution', command: 'issue receipt', exitCode: null };
  for (const item of [edit, image, shell]) observeTool(state, item);
  recoverActions(state, [{ id: 'old', itemsView: 'summary', items: [{ id: 'shell', type: shell.type }] }]);
  assert.equal(state.tools.shell.exitCode, null);
  const items = [
    { ...edit, status: 'failed', changes: [{ path: 'old.js', kind: { type: 'update', move_path: 'new.js' }, diff: 'private' }] },
    { ...image, status: 'completed', savedPath: '/images/art.png', result: 'private' },
    { ...shell, status: 'failed', exitCode: 143, aggregatedOutput: 'private' },
  ];
  const history = [{ id: 'old', itemsView: 'full', status: 'interrupted', items }];
  assert.deepEqual(recoverActions(state, history), []);
  const saved = structuredClone(state);
  recoverActions(state, history);
  assert.deepEqual(state, saved);
  const { uncertainTools } = JSON.parse(continuationPrompt(state).split('\n')[1]);
  assert.equal(uncertainTools.image.status, 'outcome-unknown');
  assert.equal(uncertainTools.image.historyStatus, 'completed');
  assert.equal(uncertainTools.edit.possiblePartialEffects, true);
  assert.equal(uncertainTools.shell.possiblePartialEffects, true);
  assert.equal(uncertainTools.shell.exitCode, 143);
  for (const text of [formatRunSummary(state), taskPreview(state), continuationPrompt(state)]) {
    assert.match(text, /old\.js.*new\.js/);
    assert.match(text, /\/images\/art\.png/);
    assert.doesNotMatch(text, /private/);
  }
  assert.doesNotMatch(JSON.stringify(state), /private/);
});

test('a retry with compacted history cannot assign a different turn to one lost start', () => {
  const old = { id: 'old', items: [] };
  const lost = { id: 'lost', items: [{ type: 'commandExecution', id: 'receipt', command: 'request review' }] };
  const manual = { id: 'manual', items: [{ type: 'commandExecution', id: 'foreign', command: 'private' }] };
  for (const first of [[old, lost], [old, { id: 'lost', itemsView: 'summary', items: [] }], [old, lost, manual]]) {
    const state = { tools: {}, lastTurnId: 'old', startPending: true, historyIncomplete: true };
    recoverActions(state, first);
    const saved = structuredClone(state);
    const previous = beginTurn(state, 'manual');
    Object.assign(state, previous);
    recoverActions(state, [old, manual]);
    assert.equal(state.tools.foreign, undefined);
    assert.deepEqual(state.incompleteTurnIds, saved.incompleteTurnIds);
    assert.equal(state.lastTurnId, 'old');
    recoverActions(state, [old, lost, manual]);
    if (first.length === 2) {
      assert.equal(state.tools.receipt.recoveredFromTurn, 'lost');
      assert.equal(state.historyIncomplete, undefined);
    } else {
      assert.deepEqual(state.tools, {});
      assert.equal(state.historyIncomplete, true);
    }
  }
});

test('a sole candidate cannot fill a saved gap or contradict a provisional turn missing from history', () => {
  const turns = [{ id: 'old', items: [] }, { id: 'manual', items: [{ type: 'commandExecution', id: 'foreign' }] }];
  for (const extra of [
    { incompleteTurnIds: [null] },
    { incompleteTurnIds: ['missing'] },
    { tools: { upload: { type: 'commandExecution', unconfirmedTurnId: 'missing', status: 'outcome-unknown' } } },
  ]) {
    const state = { tools: {}, lastTurnId: 'old', startPending: true, historyIncomplete: true, ...extra };
    recoverActions(state, turns);
    assert.equal(state.tools.foreign, undefined);
    assert.equal(state.historyIncomplete, true);
  }
});

test('matching provisional evidence survives missing history without resolving unrelated gaps', () => {
  const old = { id: 'old', items: [] }, earlier = { id: 'earlier', items: [] };
  const lost = { id: 'lost', items: [
    { type: 'commandExecution', id: 'receipt', status: 'completed', exitCode: 0 },
    { type: 'fileChange', id: 'late' },
  ] };
  for (const [first, gaps, provisional] of [
    [[], undefined], [[old, lost], ['earlier']], [[old, lost], [null]], [[old, lost], undefined, true],
  ]) {
    const tools = { receipt: { type: 'commandExecution', status: 'outcome-unknown', unconfirmedTurnId: 'lost' } };
    if (provisional) tools.older = { ...tools.receipt, unconfirmedTurnId: 'earlier' };
    const state = { tools, lastTurnId: 'old', startPending: true, historyIncomplete: true, incompleteTurnIds: gaps };
    recoverActions(state, first);
    const retry = JSON.parse(JSON.stringify(state));
    recoverActions(retry, [earlier, old, lost]);
    assert.equal(retry.tools.receipt.exitCode, 0);
    assert.equal(retry.tools.receipt.status, 'outcome-unknown');
    assert.equal(retry.tools.late.recoveredFromTurn, 'lost');
    assert.deepEqual(retry.incompleteTurnIds, gaps?.includes(null) ? [null] : undefined);
  }
});

test('reused IDs keep distinct turns and legacy conflicts without duplicating a replay', () => {
  const item = { id: 'job', type: 'mcpToolCall', server: 'local', tool: 'submit', status: 'failed' };
  const receipt = { type: item.type, target: 'local / submit', status: 'completed' };
  for (const previous of [
    { ...receipt, turnId: 'first', status: 'failed' },
    { ...receipt, target: 'local / read', status: 'failed' },
    receipt,
    { type: 'commandExecution', status: 'completed', command: 'read draft', exitCode: 0 },
  ]) {
    const state = { lastTurnId: 'second', tools: { job: previous, 'job#1': receipt } };
    const turns = [{ id: 'second', items: [item, item] }];
    recoverActions(state, turns);
    assert.equal(Object.keys(state.tools).length, 3);
    assert.deepEqual(state.tools.job, previous);
    assert.deepEqual(state.tools['job#1'], receipt);
    const action = Object.values(state.tools).find(tool => tool.recoveredFromTurn === 'second');
    assert.equal(action.itemId, 'job');
    assert.equal(action.status, 'outcome-unknown');
    const saved = JSON.parse(JSON.stringify(state));
    assert.deepEqual(recoverActions(saved, turns), []);
    assert.equal(JSON.stringify(saved), JSON.stringify(state));
  }
});

test('live events distinguish turns even for the same tool and opaque IDs resembling local keys', () => {
  const state = { turnId: 'first', tools: {} };
  const item = { id: '__proto__', type: 'mcpToolCall', server: 'local', tool: 'submit' };
  observeTool(state, item);
  state.turnId = 'second';
  observeTool(state, item);
  observeTool(state, item).status = 'completed';
  observeTool(state, { ...item, id: '__proto__#1' });
  assert.equal(Object.keys(state.tools).length, 3);
  assert.equal(state.tools.__proto__.status, 'outcome-unknown');
  assert.equal(state.tools.__proto__.turnId, 'first');
  assert.equal(Object.values(state.tools).filter(tool => tool.status === 'completed').length, 1);
  assert.deepEqual(recoverActions(state, [{ id: 'second', items: [item] }]), []);
});

test('the interrupted turn gets space in both bounded previews and the continuation prompt', () => {
  const state = { id: 'review', lastTurnId: 'last', tools: {} };
  for (let i = 0; i < 9; i++) {
    observeTool(state, { type: 'commandExecution', id: 'old-' + i, command: 'older ' + 'x'.repeat(i === 7 ? 900 : 2200) });
  }
  recoverActions(state, [{ id: 'last', items: [
    { type: 'mcpToolCall', id: 'submit', server: 'review', tool: 'submit', status: 'inProgress' },
  ] }]);
  assert.equal(state.tools.submit.recoveredFromTurn, 'last');
  const facts = JSON.parse(continuationPrompt(state).split('\n')[1]);
  assert.ok(facts.uncertainTools.submit);
  assert.ok(facts.omittedUncertainTools > 0);
  assert.equal(Object.keys(facts.uncertainTools).length + facts.omittedUncertainTools, 10);
  for (const preview of [formatRunSummary(state), taskPreview(state)]) {
    assert.match(preview, /8 of 10 unconfirmed actions/);
    assert.match(preview, /review \/ submit[\s\S]*older/);
  }
});
