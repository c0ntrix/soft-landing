// Local stdio server. All files belong to the test's disposable project.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { appendFileSync, existsSync, writeFileSync } from 'node:fs';
import { createInterface } from 'node:readline';

const scenario = process.env.TEST_SCENARIO;
const threadId = 'saved';
const action = { id: 'review', type: 'commandExecution', command: 'record receipt', status: 'inProgress' };
const checkpoint = {
  goal: 'Review the draft', completed: ['Saved a draft'], files: ['draft.md'], tests: [],
  open: ['Check for a review receipt'], uncertain: [], nextStep: 'Verify the review.',
};
const message = {
  id: 'draft', type: 'agentMessage',
  text: '<soft-landing-checkpoint>' + JSON.stringify(checkpoint) + '</soft-landing-checkpoint>',
};
const resetsAt = Math.floor(Date.now() / 1000) + 3600;
const quota = usedPercent => ({ rateLimits: { limitId: 'codex', primary: { usedPercent, windowDurationMins: 300, resetsAt } } });
const send = (...messages) => process.stdout.write(messages.map(data => JSON.stringify(data)).join('\n') + '\n');
const notify = (method, params) => send({ method, params: { threadId, turnId: 'one', ...params } });
const denial = { method: 'account/rateLimits/updated', params: { ordinaryUsageAllowed: false } };
const completed = { method: 'turn/completed', params: { threadId, turn: { id: 'one', status: 'completed' } } };
const finalAction = scenario === 'interrupt-failed' ? { ...action, status: 'failed', exitCode: 130 } : action;
const receipt = () => appendFileSync('receipt.txt', 'recorded\n');
let resumed = false;
let steerId;
const input = createInterface({ input: process.stdin });
if (scenario === 'shutdown') process.on('SIGTERM', () => {});
input.on('close', () => {
  if (scenario === 'shutdown') {
    writeFileSync('closing', '');
    const waiting = setInterval(() => {
      if (existsSync('allow-exit')) clearInterval(waiting);
    }, 10);
    // Bound the fixture's lifetime even if the controller was killed.
    setTimeout(() => clearInterval(waiting), 5000).unref();
  }
  // A command already in flight can act after the controller dies, without
  // an item notification reaching its journal. Only thread history has it.
  if (!resumed && scenario === 'crash') receipt();
});
input.on('line', line => {
  const { id, method, params } = JSON.parse(line);
  const reply = result => send({ id, result });
  if (method === 'initialize') reply({ userAgent: 'abrupt-test' });
  else if (method === 'account/read') reply({ account: { type: 'chatgpt' } });
  else if (method === 'account/rateLimits/read') {
    if (process.env.HOLD_READ) return send(denial);
    reply({ ...quota(0), ordinaryUsageAllowed: process.env.RECOVERED ? true : null });
  } else if (method === 'thread/start') reply({ thread: { id: threadId } });
  else if (method === 'thread/resume') {
    resumed = true;
    assert.equal(params.threadId, threadId);
    if (process.env.ARCHIVED) return send({ id, error: { code: -32000, message: 'Restore the archived thread first.' } });
    const previous = ['reject', 'complete', 'late-denial'].includes(scenario)
      ? { id: 'one', status: 'completed', items: [message] }
      : { id: 'one', status: 'interrupted', items: [message, finalAction] };
    reply({ thread: { id: threadId, status: { type: 'idle' }, turns: [previous] } });
  } else if (method === 'turn/start' && resumed) {
    if (process.env.LOSE_RECEIPT) {
      receipt();
      process.exit(0);
    }
    if (process.env.REJECT_START) {
      const rejected = { id, error: { code: -32000, message: 'Continuation rejected' } };
      if (process.env.REJECT_START === 'billing') return send(rejected, { method: 'account/updated', params: { authMode: 'apikey' } });
      return send(rejected);
    }
    writeFileSync('resume-input.txt', params.input[0].text);
    const turnId = randomUUID();
    reply({ turn: { id: turnId } });
    notify('turn/completed', { turnId, turn: { id: turnId, status: 'completed' } });
  } else if (method === 'turn/start') {
    writeFileSync('draft.md', 'original\n', { flag: 'wx' });
    reply({ turn: { id: 'one' } });
    notify('item/completed', { item: message });
    if (scenario === 'crash-after-receipt') receipt();
    if (scenario === 'shutdown' || scenario === 'complete') send(completed);
    if (scenario === 'late-denial' || scenario === 'moved-records') notify('account/rateLimits/updated', quota(85));
    if (scenario === 'reject') notify('account/rateLimits/updated', quota(95));
    if (scenario === 'interrupt' || scenario === 'interrupt-failed') {
      receipt();
      notify('item/started', { item: action });
    }
  } else if (method === 'turn/steer') {
    assert.equal(params.expectedTurnId, 'one');
    // The warning proves the controller has processed turn/start before this batch.
    if (scenario === 'late-denial') return send(completed, denial, { id, result: { turnId: 'one' } });
    if (scenario === 'moved-records') {
      writeFileSync('steering', '', { flag: 'wx' });
      const waiting = setInterval(() => {
        if (!existsSync('continue.txt')) return;
        clearInterval(waiting);
        reply({ turnId: 'one' });
        notify('item/started', { item: action });
        send(completed);
      }, 10);
      input.once('close', () => clearInterval(waiting));
      return;
    }
    assert.match(params.input[0].text, /SOFT LANDING HANDOFF/);
    if (scenario === 'reject') {
      send({ id, error: { code: -32000, message: 'Pause rejected' } });
      send(completed);
    } else {
      steerId = id;
      writeFileSync('steering', '', { flag: 'wx' });
    }
  } else if (method === 'turn/interrupt') {
    assert.equal(params.turnId, 'one');
    // Keep the first receipt pending until the second signal reaches us.
    send({ id: steerId, result: { turnId: 'one' } });
    reply({});
    if (scenario === 'interrupt-failed') notify('item/completed', { item: finalAction });
    notify('turn/completed', { turn: { id: 'one', status: 'interrupted', items: [message, finalAction] } });
  } else if (id !== undefined) throw new Error('Unexpected request: ' + method);
});
