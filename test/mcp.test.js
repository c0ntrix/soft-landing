import test from 'node:test';
import assert from 'node:assert/strict';
import { PassThrough, Readable } from 'node:stream';
import { version } from '#app/environment.js';
import { serveMcp } from '#app/mcp.js';

const tools = [{ name: 'checkpoint', description: 'Save progress', inputSchema: { type: 'object' },
  annotations: { readOnlyHint: false } }];
const serverInfo = { name: 'soft-landing', version };
const request = (id, method, params) => ({ jsonrpc: '2.0', id, method, params });
const frame = message => JSON.stringify(message) + '\n';
const initialize = (protocolVersion = '2025-11-25') => request(0, 'initialize', {
  protocolVersion, clientInfo: { name: 'test', version: '1' }, capabilities: {},
});
const initialized = request(undefined, 'notifications/initialized');
const metadata = {
  'io.modelcontextprotocol/protocolVersion': '2026-07-28',
  'io.modelcontextprotocol/clientCapabilities': {},
};

async function exchange(messages, reply = () => 'saved') {
  const input = Readable.from(messages.map(m => typeof m === 'string' || Buffer.isBuffer(m) ? m : frame(m)));
  const output = new PassThrough();
  const calls = [];
  let stdout = '';
  output.setEncoding('utf8').on('data', data => { stdout += data; });
  await serveMcp({ input, output, tools, call(name, args) {
    calls.push({ name, args });
    return reply(args);
  } });
  if (stdout) assert.ok(stdout.endsWith('\n'));
  return { calls, replies: stdout.split('\n').slice(0, -1).map(line => JSON.parse(line)) };
}

test('stdio negotiates a legacy revision and serves only tools after initialization', async () => {
  const save = id => request(id, 'tools/call', { name: 'checkpoint' });
  const { calls, replies } = await exchange([
    initialized, save(-1), initialize(), save(1), request(2, 'ping'), initialized,
    request(3, 'tools/list'), save('save'), request(4, 'resources/list'),
  ]);
  assert.deepEqual(replies.map(r => r.id), [-1, 0, 1, 2, 3, 'save', 4]);
  assert.equal(replies[0].error.code, -32602);
  assert.deepEqual(replies[1].result, { protocolVersion: '2025-11-25', serverInfo, capabilities: { tools: {} } });
  assert.equal(replies[2].error.code, -32602);
  assert.deepEqual(replies[3].result, {});
  assert.deepEqual(replies[4].result, { tools });
  assert.deepEqual(replies[5], { jsonrpc: '2.0', id: 'save', result: { content: [{ type: 'text', text: 'saved' }], isError: false } });
  assert.equal(replies[6].error.code, -32601);
  assert.deepEqual(calls, [{ name: 'checkpoint', args: {} }]);

  for (const offered of ['2025-06-18', '2024-11-05', '2025-03-26', 'unknown']) {
    const { replies: [response] } = await exchange([initialize(offered)]);
    assert.equal(response.result.protocolVersion, ['unknown', '2025-03-26'].includes(offered) ? '2025-11-25' : offered);
  }
});

test('stateless clients can call directly and must supply request metadata every time', async () => {
  const invoke = (id, _meta) => request(id, 'tools/call', { name: 'checkpoint', _meta });
  const { calls, replies } = await exchange([
    invoke(1, metadata), request(2, 'server/discover', { _meta: metadata }),
    request(3, 'tools/list', { _meta: metadata }), invoke(4), invoke(5, { 'io.modelcontextprotocol/protocolVersion': '2026-07-28' }),
    invoke(6, { ...metadata, 'io.modelcontextprotocol/protocolVersion': 'unknown' }),
  ]);
  const [saved, discovery, list, absent, partial, unsupported] = replies;
  assert.equal(saved.result.resultType, 'complete');
  assert.equal(calls.length, 1);
  for (const { result } of [discovery, list]) {
    assert.equal(result.resultType, 'complete');
    assert.deepEqual(result._meta['io.modelcontextprotocol/serverInfo'], serverInfo);
    assert.equal(result.cacheScope, 'private');
    assert.equal(result.ttlMs, 0);
  }
  assert.equal(discovery.result.supportedVersions[0], '2026-07-28');
  assert.ok(!discovery.result.supportedVersions.includes('2025-03-26'));
  assert.deepEqual(discovery.result.capabilities, { tools: {} });
  assert.deepEqual(list.result.tools, tools);
  assert.equal(absent.error.code, -32602);
  assert.equal(partial.error.code, -32602);
  assert.equal(unsupported.error.code, -32022);
  assert.deepEqual(unsupported.error.data, { requested: 'unknown', supported: discovery.result.supportedVersions });
});

test('a burst of checkpoint calls is bounded per server and can retry after one second', async t => {
  let reading = 0;
  t.mock.method(performance, 'now', () => ++reading <= 10 ? 0 : reading === 11 ? 999 : 1000);
  const invoke = id => request(id, 'tools/call', { name: 'checkpoint', _meta: metadata });
  const { calls, replies } = await exchange([
    ...Array.from({ length: 11 }, (_, i) => invoke(i)), request(11, 'tools/list', { _meta: metadata }), invoke(12),
  ]);
  assert.equal(calls.length, 11);
  assert.ok(replies.slice(0, 10).every(reply => !reply.result.isError));
  assert.equal(replies[10].result.isError, true);
  assert.match(replies[10].result.content[0].text, /Too many tool calls\. Wait one second/);
  assert.deepEqual(replies[11].result.tools, tools);
  assert.equal(replies[12].result.isError, false);
});

test('notifications, invalid envelopes and unknown tools cannot invoke a tool', async () => {
  const save = request(1, 'tools/call', { name: 'checkpoint' });
  const { calls, replies } = await exchange([
    request(0, 'initialize', {}), initialize(), initialized,
    { ...save, id: undefined }, request(undefined, 'notifications/cancelled', { requestId: 1 }),
    { ...save, id: null }, { ...save, id: 1.5 }, { ...save, id: {} }, { ...save, jsonrpc: '1.0' },
    { ...save, result: {} }, { ...save, error: {} }, [save],
    ...[null, [], { name: '__proto__' }, { name: 'checkpoint', arguments: null },
      { name: 'checkpoint', arguments: [] }, { name: 'checkpoint', task: {} },
      { name: 'checkpoint', _meta: [] }].map((params, index) => request(10 + index, 'tools/call', params)),
  ]);
  assert.deepEqual(calls, []);
  assert.deepEqual(replies.map(r => r.error?.code), [-32602, undefined, ...Array(7).fill(-32600), ...Array(7).fill(-32602)]);
});

test('duplicate JSON fields cannot erase restrictions or switch tools, even with escaped keys', async () => {
  const save = frame(request('save', 'tools/call', { name: 'checkpoint', arguments: {
    goal: 'Draft only', uncertain: ['Private warning'], nextStep: 'Check the receipt.',
  } }));
  const { calls, replies } = await exchange([
    initialize(), initialized,
    save.replace('"nextStep"', '"uncertain":[],"nextStep"'),
    save.replace('"nextStep"', '"go\\u0061l":"Publish","nextStep"'),
    save.replace('"arguments"', '"arguments":{},"arguments"'),
    save.replace('"name"', '"name":"another_tool","name"'),
    save.replace('"method"', '"id":"private id","method"'),
    '{"jsonrpc":"1.0","id":1,"id":"private id","method":"ping"}\n',
    save.replace('"method"', '"method":"ping","method"'),
    '{"jsonrpc":"2.0","method":"notifications/initialized","params":{"a":1,"a":2}}\n',
    request('still here', 'ping'),
  ]);
  assert.deepEqual(calls, []);
  assert.deepEqual(replies.slice(1, -1).map(r => [r.id, r.error.code]), [
    ...Array(4).fill(['save', -32602]), ...Array(3).fill([undefined, -32600]),
  ]);
  assert.doesNotMatch(JSON.stringify(replies), /private|publish/i);
  assert.deepEqual(replies.at(-1), { jsonrpc: '2.0', id: 'still here', result: {} });
});

test('nested and wide metadata cannot overflow the field check or confuse quoted punctuation with keys', async () => {
  const args = { goal: 'Check \\"x\\": {"goal":"y"} and \\\\ before retrying.', files: ['a:b', '🪂'] };
  const save = frame(request(7, 'tools/call', { name: 'checkpoint', arguments: args,
    _meta: { ...metadata, nested: 'placeholder', siblings: [{ goal: 1 }, { goal: 2 }] } }));
  const deep = '['.repeat(40000) + '{"a":1,"a":2}' + ']'.repeat(40000);
  const wide = '[' + '0,'.repeat(200000) + '0]';
  const { calls, replies } = await exchange([save.replace('"placeholder"', deep), save.replace('"placeholder"', wide)]);
  assert.equal(replies[0].error.code, -32602);
  assert.equal(replies[1].result.isError, false);
  assert.deepEqual(calls, [{ name: 'checkpoint', args }]);
});

test('split UTF-8, CRLF and multiline tool errors remain single messages, with no replay on failure', async () => {
  const args = { text: '🪂\nnext' };
  const save = Buffer.from(JSON.stringify(request('a', 'tools/call', { name: 'checkpoint', arguments: args })) + '\r\n');
  const split = save.indexOf('🪂') + 1;
  const { calls, replies } = await exchange([
    frame(initialize()) + frame(initialized), save.subarray(0, split), save.subarray(split), request('b', 'ping'),
  ], async () => { throw new Error('Review the checkpoint.\nChoose a next step.'); });
  assert.deepEqual(calls, [{ name: 'checkpoint', args }]);
  assert.deepEqual(replies[1].result, {
    isError: true, content: [{ type: 'text', text: 'Review the checkpoint.\nChoose a next step.' }],
  });
  assert.equal(replies[2].id, 'b');
});

test('invalid UTF-8, malformed, oversized and truncated lines never execute a valid-looking suffix', async () => {
  const save = request(1, 'tools/call', { name: 'checkpoint' });
  const { calls, replies } = await exchange([
    initialize(), initialized, '{bad json\n', Buffer.from([0x22, 0xff, 0x22, 0x0a]),
    Buffer.alloc(1024 * 1024, 32), ' ', save, request('still here', 'ping'), JSON.stringify(save),
  ]);
  assert.deepEqual(calls, []);
  assert.deepEqual(replies.slice(1, 4).map(r => r.error.code), [-32700, -32700, -32600]);
  assert.deepEqual(replies.slice(4), [{ jsonrpc: '2.0', id: 'still here', result: {} }]);
});
