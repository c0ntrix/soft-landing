import { appendFileSync, readdirSync, readFileSync, watch, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createInterface } from 'node:readline';

const threadId = 'disconnect-thread';
const action = { id: 'action', type: 'commandExecution', command: 'record simulated action' };
const checkpoint = {
  goal: 'Test disconnect recovery',
  completed: ['Saved recovery progress'],
  files: [],
  tests: [],
  open: ['Verify the simulated action'],
  uncertain: [],
  nextStep: 'Inspect the action log before proceeding',
};
const send = message => process.stdout.write(JSON.stringify(message) + '\n');
const notify = (method, params) => send({ method, params: { threadId, ...params } });
let cwd;
let resumed = false;

function runAction() {
  appendFileSync(join(cwd, 'action.log'), action.command + '\n');
  notify('item/started', { item: action });
}

const input = createInterface({ input: process.stdin });
input.on('line', line => {
  const { id, method, params } = JSON.parse(line);
  const reply = result => send({ id, result });
  if (method === 'initialize') reply({ userAgent: 'disconnect-test' });
  else if (method === 'account/read') reply({ account: { type: 'chatgpt' } });
  else if (method === 'account/rateLimits/read') {
    reply({ rateLimits: { limitId: 'codex', primary: { usedPercent: 0, windowDurationMins: 300, resetsAt: Date.now() / 1000 + 3600 } } });
  } else if (method === 'thread/start' || method === 'thread/resume') {
    cwd = params.cwd;
    resumed = method === 'thread/resume';
    if (resumed && params.threadId !== threadId) throw new Error('Unexpected resumed thread');
    reply({ thread: { id: threadId, status: { type: 'idle' }, turns: [] } });
  } else if (method === 'turn/start') {
    const turn = { id: resumed ? 'resumed-turn' : 'interrupted-turn' };
    reply({ turn });
    notify('turn/started', { turn });
    if (resumed) {
      const text = params.input[0].text;
      writeFileSync(join(cwd, 'resume-input.txt'), text);
      // The simulated agent retries its last action if the controller does not instruct it to verify without replay.
      if (!text.includes('Check incomplete tools without replaying them.')) runAction();
      notify('turn/completed', { turn: { ...turn, status: 'completed' } });
      return;
    }

    const runs = join(cwd, '.soft-landing', 'runs');
    const events = join(runs, readdirSync(runs)[0], 'events.jsonl');
    // Wait until the controller has consumed the start notification before dropping the connection.
    watch(events, { persistent: false }, () => {
      if (readFileSync(events, 'utf8').includes('"type":"item/started"')) process.exit(17);
    });
    notify('item/completed', {
      item: { id: 'progress', type: 'agentMessage', text: '<soft-landing-checkpoint>' + JSON.stringify(checkpoint) + '</soft-landing-checkpoint>' },
    });
    runAction();
  } else if (id !== undefined) {
    throw new Error('Unexpected request: ' + method);
  }
});
