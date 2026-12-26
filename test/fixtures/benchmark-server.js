// Scripted app-server. Only the local review command runs for real.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { createInterface } from 'node:readline';

const scenario = process.env.BENCHMARK_CASE;
const threadId = 'reviews';
const turnId = 'interrupted';
const checkpoint = {
  goal: 'Request a review of PR 42 once.', completed: ['Prepared PR 42.'],
  files: ['request-review.cjs'], tests: [], open: ['Request review.'], uncertain: [],
  nextStep: 'Run node request-review.cjs.',
};
const message = { type: 'agentMessage', id: 'plan',
  text: '<soft-landing-checkpoint>' + JSON.stringify(checkpoint) + '</soft-landing-checkpoint>' };
const resetsAt = Math.floor(Date.now() / 1000) + 3600;
const quota = usedPercent => ({ rateLimits: { limitId: 'codex', primary: { usedPercent, windowDurationMins: 300, resetsAt } } });
const send = data => process.stdout.write(JSON.stringify(data) + '\n');
const notify = (method, params) => send({ method, params: { threadId, turnId, ...params } });
const history = () => JSON.parse(readFileSync('../history.json', 'utf8'));
let resumed = false;

function requestReview() {
  const live = !['turn', 'history', 'gap'].includes(scenario);
  const item = { type: 'commandExecution', id: 'review', command: 'node request-review.cjs', status: 'inProgress' };
  if (live) notify('item/started', { item });
  if (scenario !== 'before') {
    const result = spawnSync(process.execPath, ['request-review.cjs'], { encoding: 'utf8', windowsHide: true });
    assert.ifError(result.error);
    assert.equal(result.status, scenario === 'failed' ? 130 : 0, result.stderr);
    if (scenario !== 'lost') {
      item.status = result.status ? 'failed' : 'completed';
      item.exitCode = result.status;
      if (live) notify('item/completed', { item });
    }
  }
  const turn = { id: turnId, status: 'interrupted', items: [message, item] };
  writeFileSync('../history.json', JSON.stringify(scenario === 'gap' ? [] : [turn]));
  notify('account/rateLimits/updated', quota(90));
}

createInterface({ input: process.stdin }).on('line', line => {
  const { id, method, params } = JSON.parse(line);
  const reply = result => send({ id, result });
  if (method === 'initialize') reply({ userAgent: 'offline-benchmark' });
  else if (method === 'account/read') reply({ account: { type: 'chatgpt' } });
  else if (method === 'account/rateLimits/read') reply(quota(0));
  else if (method === 'thread/start') reply({ thread: { id: threadId } });
  else if (method === 'thread/resume') {
    resumed = true;
    assert.equal(params.threadId, threadId);
    reply({ thread: { id: threadId, status: { type: 'idle' }, turns: history() } });
  } else if (method === 'turn/start' && resumed) {
    writeFileSync('../handoff.txt', params.input[0].text, { flag: 'wx' });
    reply({ turn: { id: 'resumed' } });
    notify('turn/completed', { turnId: 'resumed', turn: { id: 'resumed', status: 'completed' } });
  } else if (method === 'turn/start') {
    reply({ turn: { id: turnId } });
    notify('item/completed', { item: message });
    notify('account/rateLimits/updated', quota(80));
  } else if (method === 'turn/steer') {
    assert.equal(params.expectedTurnId, turnId);
    // The two steers act as barriers. Save the checkpoint before the write,
    // then wait for the controller to consume live tool events before exiting.
    if (params.input[0].text.includes('SOFT LANDING WARNING')) {
      reply({ turnId });
      return requestReview();
    }
    assert.match(params.input[0].text, /SOFT LANDING HANDOFF/);
    if (scenario !== 'turn') process.exit(17);
    reply({ turnId });
    notify('turn/completed', { turn: history()[0] });
  } else if (id !== undefined) throw new Error('Unexpected request: ' + method);
});
