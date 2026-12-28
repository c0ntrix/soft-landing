import { randomUUID } from 'node:crypto';
import { appendFileSync } from 'node:fs';
import { createInterface } from 'node:readline';

const threadId = 'continuation';
const send = message => process.stdout.write(JSON.stringify(message) + '\n');
const notify = (method, params) => send({ method, params: { threadId, ...params } });
const quota = usedPercent => ({ rateLimits: { primary: { usedPercent, windowDurationMins: 300 } } });
let turnId;
const finish = () => notify('turn/completed', { turn: { id: turnId, status: 'completed' } });
createInterface({ input: process.stdin }).on('line', line => {
  const { id, method, params } = JSON.parse(line);
  const reply = result => send({ id, result });
  if (method === process.env.TEST_BLOCK) {
    notify('account/rateLimits/updated', { ordinaryUsageAllowed: false });
    return send({ id, error: { code: -32603, message: 'Rejected ' + method } });
  }
  if (method === 'initialize') reply({ userAgent: 'fixture/0.180.0' });
  else if (method === 'account/read') reply({ account: { type: 'chatgpt' } });
  else if (method === 'account/rateLimits/read') {
    const gate = params.threadId === threadId ? 'scoped' : 'initial';
    reply(quota(process.env.TEST_BLOCK === gate ? 95 : 5));
  } else if (method === 'thread/start' || method === 'thread/resume') {
    turnId = method === 'thread/start' ? 'first' : randomUUID();
    reply({ thread: { id: threadId, status: { type: 'idle' }, turns: JSON.parse(process.env.TEST_HISTORY || '[]') } });
  } else if (method === 'turn/start') {
    appendFileSync('turns.jsonl', JSON.stringify(params.input[0].text) + '\n');
    reply({ turn: { id: turnId } });
    if (process.env.TEST_ITEM) notify('item/completed', { turnId, item: JSON.parse(process.env.TEST_ITEM) });
    if (turnId === 'first') notify('account/rateLimits/updated', quota(95));
    else finish();
  } else if (method === 'turn/steer') {
    reply({ turnId });
    const checkpoint = { goal: 'Revise both chapters.', completed: [], files: [], tests: [], open: [], uncertain: [], nextStep: 'Read both chapters.' };
    const text = '<soft-landing-checkpoint>' + JSON.stringify(checkpoint) + '</soft-landing-checkpoint>';
    notify('item/completed', { turnId, item: { type: 'agentMessage', id: 'pause', text } });
    finish();
  } else if (id !== undefined) throw new Error('Unexpected request: ' + method);
});
