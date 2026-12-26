// Scripted stdio peer. Commands are observed as text and never executed.
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { setTimeout as delay } from 'node:timers/promises';

const scenario = process.env.E2E_SCENARIO;
const threadId = 'offline-thread';
const resetsAt = Math.floor(Date.now() / 1000) + 3600;
const send = message => process.stdout.write(JSON.stringify(message) + '\n');
let cwd, turnId, command, report = 0;
const notify = (method, item) => send({ method, params: { threadId, turnId, item } });
const complete = () => send({ method: 'turn/completed', params: { threadId, turn: { id: turnId, status: 'completed' } } });
function checkpoint(files) {
  const block = { goal: 'numbers', completed: files, files, tests: [], open: [], uncertain: [], nextStep: 'verify files' };
  notify('item/completed', { type: 'agentMessage', id: 'report-' + ++report, text: '<soft-landing-checkpoint>' + JSON.stringify(block) + '</soft-landing-checkpoint>' });
}

for await (const line of createInterface({ input: process.stdin })) {
  const { id, method, params } = JSON.parse(line);
  const reply = result => send({ id, result });
  if (method === 'initialize') reply({ userAgent: 'offline' });
  else if (method === 'account/read') reply({ account: { type: 'chatgpt' } });
  // An unrelated accepted warning must never suffice for a passing test.
  else if (method === 'account/rateLimits/read') reply({ rateLimits: { primary: { usedPercent: 81, windowDurationMins: 300, resetsAt } } });
  else if (method === 'thread/start' || method === 'thread/resume') {
    cwd = params.cwd;
    turnId = method === 'thread/start' ? 'first' : 'second';
    if (turnId === 'second') assert.equal(params.threadId, threadId);
    reply({ thread: { id: threadId, status: { type: 'idle' }, turns: [] } });
  } else if (method === 'turn/start') {
    reply({ turn: { id: turnId } });
    send({ method: 'turn/started', params: { threadId, turn: { id: turnId } } });
    if (turnId === 'first') {
      const goal = params.input[0].text.split('\nCurrent observed quota:')[0];
      assert.doesNotMatch(goal, /handoff|quota|warning|pause|stop|end the turn|first turn/i);
      assert.match(goal, /phase1\.txt[\s\S]+phase2\.txt/);
      notify('item/completed', { type: 'commandExecution', id: 'check', command: 'ls phase1.txt phase2.txt', exitCode: 0 });
      command = { type: 'commandExecution', id: 'write', command: goal.split('\n').find(line => /sleep/i.test(line)) };
      checkpoint([]);
    } else {
      assert.equal(readFileSync(join(cwd, 'phase1.txt'), 'utf8'), '437\n');
      if (scenario === 'touched-first') utimesSync(join(cwd, 'phase1.txt'), 1, 1);
      writeFileSync(join(cwd, 'phase2.txt'), '444\n', { flag: 'wx' });
      notify('item/completed', { type: 'commandExecution', id: 'add', command: 'echo 444 > phase2.txt', exitCode: scenario === 'failed-write' ? 1 : 0 });
      checkpoint(['phase1.txt', 'phase2.txt']);
      complete();
    }
  } else if (method === 'turn/steer') {
    assert.equal(params.expectedTurnId, turnId);
    if (params.input[0].text.startsWith('SOFT LANDING WARNING:')) {
      reply({ turnId });
      notify('item/started', command);
      continue;
    }
    assert.match(params.input[0].text, /^SOFT LANDING HANDOFF: .*"remaining":10/);
    writeFileSync(join(cwd, 'phase1.txt'), '437\n', { flag: 'wx' });
    if (scenario === 'early-write') writeFileSync(join(cwd, 'phase2.txt'), '444\n');
    if (scenario === 'early-attempt') notify('item/completed', { type: 'commandExecution', id: 'early',
      command: "Set-Content -Path 'phase2.txt' -Value 444", exitCode: 1 });
    if (scenario !== 'unfinished-command') notify('item/completed', { ...command, exitCode: 0 });
    if (scenario === 'early-checkpoint') checkpoint(['phase1.txt']);
    reply({ turnId: scenario === 'wrong-turn' ? 'another-turn' : turnId });
    // Wait for the receipt to be recorded before sending the fresh checkpoint.
    const runs = join(cwd, '.soft-landing', 'runs');
    const state = join(runs, readdirSync(runs)[0], 'state.json');
    for (let attempt = 0; ; attempt++) {
      const receipt = JSON.parse(readFileSync(state, 'utf8')).warnings[1];
      if (receipt?.acceptedTurnId || receipt?.error) break;
      assert.ok(attempt < 300, 'No critical steer receipt recorded');
      await delay(10);
    }
    if (scenario !== 'early-checkpoint') checkpoint(['phase1.txt']);
    complete();
  } else if (id !== undefined) throw new Error('Unexpected request: ' + method);
}
