import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { validateConfig } from '../src/config.js';
import { Controller } from '../src/controller.js';
import { journalItem } from '../src/journal.js';
import { continuationPrompt } from '../src/recovery.js';
import { formatRunSummary } from '../src/runs.js';
import { sharePreview } from '../src/portable.js';
import { RunStore } from '../src/store.js';

const large = 'A'.repeat(1_000_000);

test('a completion event with an inconclusive tool result stays visible after the next checkpoint', t => {
  const cwd = mkdtempSync(join(tmpdir(), 'soft-landing-results-'));
  t.after(() => rmSync(cwd, { force: true, recursive: true }));
  const store = new RunStore(cwd);
  const rpc = new EventEmitter();
  const controller = new Controller({ cwd, config: validateConfig(), rpc, store });
  controller.recording = controller.turnRequested = true;
  Object.assign(controller.state, { threadId: 'thread', turnId: 'turn', goal: 'Request a review.' });
  const emit = (method, item) => rpc.emit('notification', { method, params: { threadId: 'thread', turnId: 'turn', item } });
  const call = { type: 'mcpToolCall', server: 'team', tool: 'request-review' };
  for (const result of [
    { id: 'timeout', error: { message: 'timeout with private details' } },
    { id: 'running', status: 'inProgress' },
    { id: 'unknown', status: 'unexpected' },
    { id: 'conflict', status: 'completed', error: { message: 'timeout' } },
    { id: 'failed', status: 'failed' },
    { id: 'success', status: 'completed', error: null },
    { id: 'dynamic', type: 'dynamicToolCall', status: 'completed', success: false },
    { id: 'shell', type: 'commandExecution', command: 'publish', exitCode: 130 },
    { id: 'ok', type: 'commandExecution', command: 'read', exitCode: 0 },
  ]) {
    emit('item/started', { ...call, type: result.type ?? call.type, id: result.id, status: 'inProgress' });
    emit('item/completed', { ...call, ...result });
  }
  const checkpoint = { goal: 'Request a review.', completed: [], files: [], tests: [], open: [], uncertain: [], nextStep: 'Check the review.' };
  emit('item/completed', { type: 'agentMessage', id: 'message',
    text: '<soft-landing-checkpoint>' + JSON.stringify(checkpoint) + '</soft-landing-checkpoint>' });
  const saved = new RunStore(cwd, store.id).load();
  assert.equal(saved.toolActivitySinceCheckpoint, false);
  const { uncertainTools } = JSON.parse(continuationPrompt(saved).split('\n')[1]);
  assert.deepEqual(Object.keys(uncertainTools), ['timeout', 'running', 'unknown', 'conflict', 'failed', 'dynamic', 'shell']);
  assert.equal(uncertainTools.timeout.status, 'outcome-unknown');
  assert.equal(uncertainTools.failed.status, 'failed');
  assert.equal(uncertainTools.shell.possiblePartialEffects, true);
  assert.match(formatRunSummary(saved), /timeout .*outcome-unknown.*team \/ request-review/);
  const { review } = sharePreview(cwd, store.id);
  assert.equal(review.managed.unconfirmedActions, 7);
  assert.doesNotMatch(JSON.stringify(review), /private details|request-review/);
});

test('commands keep the exact 16,000-character tail and leave the notification alone', () => {
  const item = Object.freeze({ type: 'commandExecution', id: 'cmd', status: 'failed',
    command: 'node build.js', exitCode: 1, aggregatedOutput: large + 'failed' });
  assert.deepEqual(journalItem(item), { ...item, aggregatedOutput: item.aggregatedOutput.slice(-16000), outputTruncated: true });
  const exact = { ...item, aggregatedOutput: large.slice(0, 16000) };
  assert.deepEqual(journalItem(exact), exact);
});

test('one shared diff budget retains the paths and kinds of later changes', () => {
  const changes = ['first', 'second', 'third'].map(path => Object.freeze({
    path, kind: { type: 'update', move_path: path + '.js' }, diff: '@@ patch\n' + large,
  }));
  const item = { type: 'fileChange', id: 'edit', status: 'failed', changes };
  const record = journalItem(item);
  assert.equal(record.outputTruncated, true);
  assert.match(record.changes[0].diff, /^@@ patch/);
  assert.deepEqual(record.changes.map(({ path, kind }) => ({ path, kind })),
    changes.map(({ path, kind }) => ({ path, kind })));
  assert.ok(JSON.stringify(record).length < 17000);
  const many = journalItem({ ...item, changes: Array(5000).fill(changes[0]) });
  assert.equal(many.outputTruncated, true);
  assert.equal(many.changeCount, 5000);
  assert.equal(many.changes.length, 200);
});

test('MCP results retain observations and skip media, including repeated structured and nested data', () => {
  const item = { type: 'mcpToolCall', id: 'lookup', server: 'local', tool: 'read', status: 'completed',
    arguments: { path: 'report' }, result: { content: [{ type: 'text', text: 'observed' }] } };
  assert.deepEqual(journalItem(item), item);
  const result = {
    _meta: { items: Array(10000).fill(large) },
    content: [
      { type: 'image', data: 'image-bytes' + large, mimeType: 'image/png' },
      { type: 'audio', data: 'audio-bytes' + large, mimeType: 'audio/wav' },
      { type: 'resource', resource: { blob: 'blob-bytes' + large, uri: 'example:report' } },
      { type: 'text', text: 'observed ' + large },
    ],
    structuredContent: { nested: [{ body: large }] },
  };
  const record = journalItem({ ...item, result });
  assert.equal(record.outputTruncated, true);
  assert.equal(record.arguments.path, 'report');
  assert.equal(record.result.content[2].resource.uri, 'example:report');
  assert.match(record.result.content[3].text, /^observed /);
  assert.ok(record.result.structuredContent.nested[0].body.length > 0);
  assert.doesNotMatch(JSON.stringify(record), /-bytes/);
  assert.ok(JSON.stringify(record).length < 18000);
  assert.equal(result.content[0].data.length, large.length + 11);
});

test('deep or wide opaque JSON does not require serializing the original result', () => {
  let nested = 'end';
  for (let i = 0; i < 20000; i++) nested = [nested];
  const item = { id: 'web', type: 'webSearch', query: 'example',
    results: [nested, { [large]: true }, ...Array(10000).fill({ value: 1 })] };
  const record = journalItem(item);
  assert.equal(record.outputTruncated, true);
  assert.equal(record.query, 'example');
  assert.ok(JSON.stringify(record).length < 16000);
});

test('dynamic, function and image output omit inline attachments without losing durable references', () => {
  const url = 'data:image/png;base64,' + large;
  const dynamic = journalItem({ id: 'dyn', type: 'dynamicToolCall', status: 'failed', success: false,
    tool: 'inspect', arguments: { path: 'test' }, contentItems: [
      { type: 'inputImage', imageUrl: url }, { type: 'inputText', text: 'failure' },
    ] });
  assert.equal(dynamic.outputTruncated, true);
  assert.equal(dynamic.contentItems[1].text, 'failure');
  assert.equal(dynamic.success, false);
  const output = journalItem({ type: 'functionCallOutput', id: 'out', output: [
    { type: 'input_audio', audio_url: 'data:audio/wav;base64,' + large },
    { type: 'input_image', file_id: 'photo' }, { type: 'encrypted_content', encrypted_content: large },
  ] });
  assert.equal(output.output[1].file_id, 'photo');
  assert.equal(output.outputTruncated, true);
  const image = journalItem({ type: 'imageGeneration', status: 'completed', id: 'img', result: large,
    savedPath: '/images/out.png', fileId: 'image', generationId: 'generated' });
  assert.equal(image.savedPath, '/images/out.png');
  assert.equal(image.fileId, 'image');
  assert.equal(image.generationId, 'generated');
  assert.equal(image.outputTruncated, true);
  assert.ok(JSON.stringify([dynamic, output, image]).length < 1000);
});

test('the durable journal and state agree on both item phases without losing checkpoints', t => {
  const cwd = mkdtempSync(join(tmpdir(), 'soft-landing-journal-'));
  t.after(() => rmSync(cwd, { force: true, recursive: true }));
  const store = new RunStore(cwd);
  const rpc = new EventEmitter();
  const controller = new Controller({ cwd, config: validateConfig(), rpc, store });
  controller.recording = controller.turnRequested = true;
  Object.assign(controller.state, { threadId: 'thread', turnId: 'turn' });
  const emit = (method, item) => rpc.emit('notification', { method, params: { threadId: 'thread', turnId: 'turn', item } });
  const call = { type: 'dynamicToolCall', id: 'call', tool: 'check', arguments: { input: large } };
  emit('item/started', { ...call, status: 'inProgress' });
  assert.equal(store.load().tools.call.status, 'outcome-unknown');
  emit('item/completed', { ...call, status: 'failed', contentItems: [{ type: 'inputText', text: 'failed ' + large }] });
  const tool = store.load().tools.call;
  assert.equal(tool.status, 'failed');
  assert.equal(tool.outputTruncated, true);
  assert.equal(store.load().toolActivitySinceCheckpoint, true);
  emit('item/completed', { type: 'reasoning', id: 'ignored', content: ['internal'] });
  const checkpoint = { goal: 'check', completed: [], files: [], tests: [], open: [], uncertain: ['call'], nextStep: 'verify' };
  const text = 'preamble '.repeat(2000) + '<soft-landing-checkpoint>' + JSON.stringify(checkpoint) + '</soft-landing-checkpoint>';
  emit('item/completed', { type: 'agentMessage', id: 'assistant', text });
  assert.deepEqual(store.load().checkpoint.uncertain, ['call']);
  assert.equal(store.load().toolActivitySinceCheckpoint, false);
  const events = readFileSync(join(store.dir, 'events.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
  assert.deepEqual(events.map(e => e.data.id), ['call', 'call', 'assistant']);
  assert.equal(events[0].data.outputTruncated, true);
  assert.equal(events[1].data.outputTruncated, true);
  assert.match(events[1].data.contentItems[0].text, /^failed /);
  assert.ok(JSON.stringify(events).length < 50000);
});

test('interrupted writes survive a later checkpoint without warning on reads or ordinary failures', t => {
  const cwd = mkdtempSync(join(tmpdir(), 'soft-landing-partial-'));
  t.after(() => rmSync(cwd, { force: true, recursive: true }));
  const store = new RunStore(cwd);
  const rpc = new EventEmitter();
  const controller = new Controller({ cwd, config: validateConfig(), rpc, store });
  controller.recording = controller.turnRequested = true;
  Object.assign(controller.state, { threadId: 'thread', turnId: 'turn', goal: 'Check the draft.' });
  const emit = (method, item) => rpc.emit('notification', { method, params: { threadId: 'thread', turnId: 'turn', item } });
  for (const type of ['webSearch', 'imageView', 'sleep']) emit('item/started', { id: type, type });
  const shell = { type: 'commandExecution', status: 'failed', exitCode: null, command: 'issue receipt' };
  const patch = { type: 'fileChange', status: 'failed', changes: [{ path: 'first.txt' }, { path: 'second.txt' }] };
  for (const item of [
    { ...shell, id: 'stopped' },
    { ...shell, id: 'missing', exitCode: undefined },
    { ...shell, id: 'conflict', exitCode: 0 },
    { ...shell, id: 'ordinary', exitCode: 1 },
    { ...shell, id: 'declined', status: 'declined' },
    { ...patch, id: 'batch' },
    { ...patch, id: 'done', status: 'completed' },
    { ...patch, id: 'single', changes: patch.changes.slice(0, 1) },
    { id: 'remote', type: 'dynamicToolCall', namespace: 'reviews', tool: 'submit', status: 'failed' },
  ]) emit('item/completed', item);
  const checkpoint = { goal: 'Check the draft.', completed: [], files: [], tests: [], open: [], uncertain: [], nextStep: 'Check.' };
  emit('item/completed', { type: 'agentMessage', id: 'message',
    text: '<soft-landing-checkpoint>' + JSON.stringify(checkpoint) + '</soft-landing-checkpoint>' });
  const saved = store.load();
  assert.equal(saved.toolActivitySinceCheckpoint, false);
  const { uncertainTools } = JSON.parse(continuationPrompt(saved).split('\n')[1]);
  assert.deepEqual(Object.keys(uncertainTools), ['stopped', 'missing', 'conflict', 'batch', 'remote']);
  for (const tool of Object.values(uncertainTools)) {
    assert.equal(tool.status, 'failed');
    assert.equal(tool.possiblePartialEffects, true);
  }
  const summary = formatRunSummary(saved);
  assert.match(summary, /partial effects.*issue receipt/);
  assert.match(summary, /partial effects.*first\.txt, second\.txt/);
  assert.match(summary, /reviews \/ submit/);
  assert.equal(sharePreview(cwd, store.id).review.managed.unconfirmedActions, 5);
});
