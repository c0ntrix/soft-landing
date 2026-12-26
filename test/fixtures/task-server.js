// Account-free app-server fixture for native package tests. No model/network calls.
import { appendFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { randomUUID } from 'node:crypto';
let thread = 'package-thread';
const emit = (method, params) => process.stdout.write(JSON.stringify({ method, params }) + '\n');
createInterface({ input: process.stdin }).on('line', line => {
  const m = JSON.parse(line);
  if (process.env.TEST_QUOTA_LOG) appendFileSync(process.env.TEST_QUOTA_LOG, m.method + '\n');
  const reply = result => process.stdout.write(JSON.stringify({ id: m.id, result }) + '\n');
  if (m.method === 'initialize') {
    if ('TEST_SERVER_HOME' in process.env) emit('account/rateLimits/updated', { ordinaryUsageAllowed: false });
    reply({ userAgent: 'package-test', codexHome: process.env.TEST_SERVER_HOME || undefined });
  }
  else if (m.method === 'account/read') reply({ account: process.env.TEST_SIGNED_OUT ? null : { type: 'chatgpt' }, userId: process.env.TEST_USER_ID });
  else if (m.method === 'account/rateLimits/read' && process.env.TEST_DISCONNECT_ON_DENIAL) {
    const denial = { method: 'account/rateLimits/updated', params: { ordinaryUsageAllowed: false } };
    process.stdout.write(JSON.stringify(denial) + '\n', () => process.exit(17));
  }
  else if (m.method === 'account/rateLimits/read') reply({ accountId: process.env.TEST_ACCOUNT_ID,
    rateLimits: { limitId: 'codex', primary: { usedPercent: process.env.TEST_QUOTA_LOG ? 25 : 0, windowDurationMins: 300, resetsAt: Date.now() / 1000 + 3600 } } });
  else if (m.method === 'thread/start' || m.method === 'thread/resume') reply({ thread: { id: thread, status: { type: 'idle' }, turns: [] } });
  else if (m.method === 'turn/start') {
    const turn = { id: randomUUID() };
    reply({ turn });
    emit('turn/started', { threadId: thread, turn });
    setTimeout(() => {
      const checkpoint = { goal: 'package test', completed: ['fixture turn'], files: [], tests: ['fixture only'], open: [], uncertain: [], nextStep: 'verify package state' };
      emit('item/completed', { threadId: thread, item: { id: 'message', type: 'agentMessage', text: '<soft-landing-checkpoint>' + JSON.stringify(checkpoint) + '</soft-landing-checkpoint>' } });
      emit('turn/completed', { threadId: thread, turn: { ...turn, status: 'completed' } });
    }, 25);
  } else if (m.id !== undefined) reply({});
});
