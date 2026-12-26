// Scripted app-server for the offline demo. It performs only local fixture I/O.
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createInterface } from 'node:readline';

assert.deepEqual(process.argv.slice(2), ['--listen', 'stdio://']);
const cwd = process.cwd();
const threadId = 'demo-thread';
const goal = 'Draft a release note.';
const files = ['draft.md', 'outline.md', 'attachments'];
const review = { id: 'review', type: 'commandExecution', command: 'record sample review receipt' };
const send = value => process.stdout.write(JSON.stringify(value) + '\n');
const notify = (method, params) => send({ method, params: { threadId, ...params } });
const resetsAt = Math.floor(Date.now() / 1000) + 3600;
const quota = usedPercent => ({ rateLimits: { limitId: 'codex', primary: { usedPercent, windowDurationMins: 300, resetsAt } } });
const receipt = join(cwd, 'review-receipt.txt');
let resumed = false;
let turnId;
let warned = false;

function finish(checkpoint) {
  notify('item/completed', { item: {
    id: 'checkpoint-' + turnId, type: 'agentMessage',
    text: '<soft-landing-checkpoint>' + JSON.stringify({ goal, ...checkpoint }) + '</soft-landing-checkpoint>',
  } });
  notify('turn/completed', { turn: { id: turnId, status: 'completed' } });
}

createInterface({ input: process.stdin }).on('line', line => {
  const { id, method, params } = JSON.parse(line);
  const reply = result => send({ id, result });
  if (method === 'initialize') reply({ userAgent: 'offline-demo' });
  else if (method === 'account/read') reply({ account: { type: 'chatgpt' } }); // Simulated auth response.
  else if (method === 'account/rateLimits/read') reply(quota(0));
  else if (method === 'thread/start' || method === 'thread/resume') {
    assert.equal(params.cwd, cwd);
    resumed = method === 'thread/resume';
    if (resumed) assert.equal(params.threadId, threadId);
    reply({ thread: { id: threadId, status: { type: 'idle' }, turns: [] } });
  } else if (method === 'turn/start') {
    turnId = resumed ? 'resume' : 'draft';
    reply({ turn: { id: turnId } });
    notify('turn/started', { turn: { id: turnId } });
    if (resumed) {
      const text = params.input[0].text;
      assert.match(text, /Check incomplete tools without replaying them/);
      const handoff = JSON.parse(text.split('\n')[1]);
      assert.equal(handoff.uncertainTools.review.status, 'outcome-unknown');
      assert.notEqual(handoff.inspection.files['draft.md'].sha256, handoff.checkpoint.actualState.files['draft.md'].sha256);
      assert.equal(readFileSync(receipt, 'utf8'), 'sample review recorded\n');
      assert.match(readFileSync(join(cwd, 'draft.md'), 'utf8'), /editor’s change/);
      assert.equal(existsSync(join(cwd, 'outline.md')), false);
      assert.equal(handoff.inspection.files['outline.md'], 'absent inside workspace');
      finish({
        completed: ['Verified the edited draft and the existing review receipt.'],
        files: ['draft.md', 'review-receipt.txt'], tests: ['Draft and receipt checked'],
        open: [], uncertain: [], nextStep: 'Read the final draft.',
      });
    } else {
      writeFileSync(join(cwd, 'draft.md'), '# Release note\n');
      assert.match(readFileSync(join(cwd, 'draft.md'), 'utf8'), /^# Release note\n$/);
      writeFileSync(join(cwd, 'outline.md'), '# Outline\n');
      mkdirSync(join(cwd, 'attachments'));
      notify('item/started', { item: review });
      writeFileSync(receipt, 'sample review recorded\n', { flag: 'wx' });
      notify('account/rateLimits/updated', quota(80));
    }
  } else if (method === 'turn/steer') {
    assert.equal(params.expectedTurnId, turnId);
    reply({ turnId });
    if (!warned) {
      assert.match(params.input[0].text, /^SOFT LANDING WARNING:/);
      warned = true;
      notify('account/rateLimits/updated', quota(90));
    } else {
      assert.match(params.input[0].text, /^SOFT LANDING HANDOFF:/);
      finish({
        completed: ['Saved the release-note draft and outline.'],
        files, tests: ['Draft heading check passed'],
        open: ['Review the draft.'], uncertain: ['Review action has no recorded completion.'],
        nextStep: 'Inspect changed or missing files and check the local review receipt before retrying.',
      });
    }
  } else if (id !== undefined) throw new Error('Unexpected demo request: ' + method);
});
