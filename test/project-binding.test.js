import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { checkpointTools, sharePreview } from '../src/portable.js';
import { RunStore } from '../src/store.js';

const cli = fileURLToPath(new URL('../src/cli.js', import.meta.url));
const notes = { goal: 'Private draft', nextStep: 'Check the review.', files: ['draft.md'] };
const meta = { 'io.modelcontextprotocol/protocolVersion': '2026-07-28', 'io.modelcontextprotocol/clientCapabilities': {} };

function snapshot(root) {
  return readdirSync(root, { recursive: true, withFileTypes: true }).map(entry => {
    const path = join(entry.parentPath, entry.name);
    return [path, entry.isFile() ? readFileSync(path) : null];
  }).sort(([a], [b]) => a.localeCompare(b));
}

function connect(t, folder, args = []) {
  const child = spawn(process.execPath, [cli, 'mcp', '--cwd', folder, ...args], { windowsHide: true, timeout: 15000 });
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  const closed = once(child, 'close');
  let id = 0, stderr = '';
  child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk; });
  t.after(async () => {
    child.stdin.end();
    const [code] = await closed;
    assert.equal(code, 0, stderr);
    assert.equal(stderr, '');
  });
  return async (name, args = {}) => {
    const params = { _meta: meta, name, arguments: args };
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'tools/call', params, id: ++id }) + '\n');
    const line = await lines.next();
    assert.ok(!line.done, stderr);
    const response = JSON.parse(line.value);
    assert.equal(response.id, id);
    return response.result;
  };
}

function refused(result) {
  assert.equal(result.isError, true);
  assert.match(result.content[0].text, /reconnect/i);
  assert.doesNotMatch(JSON.stringify(result.content), /private|draft|portable-|ENOENT|EACCES|\.soft-landing|[\\/]/i);
}

for (const shared of [false, true]) {
  test('an open MCP connection refuses a replacement project' + (shared ? ' with a managed share' : ''), async t => {
    const base = realpathSync.native(mkdtempSync(join(tmpdir(), 'soft landing binding ')));
    t.after(() => rmSync(base, { recursive: true, force: true }));
    const cwd = join(base, 'project'), original = join(base, 'original'), alias = join(base, 'alias');
    const create = goal => {
      mkdirSync(cwd);
      writeFileSync(join(cwd, 'draft.md'), goal);
      new RunStore(cwd, 'managed').checkpoint({ ...notes, goal, source: 'agent' }, { cwd, status: 'paused' });
      return JSON.parse(checkpointTools(cwd).call('save_checkpoint', { ...notes, goal })).id;
    };
    const first = create('Private original');
    symlinkSync(cwd, alias, process.platform === 'win32' ? 'junction' : 'dir');
    const args = shared ? sharePreview(cwd, 'managed').args : [];
    const call = connect(t, alias, args);
    const id = shared ? 'managed' : first;
    assert.match((await call('review_checkpoint', { id })).content[0].text, /Private original/);
    renameSync(cwd, original);
    const other = create('Private replacement');
    const before = snapshot(base);
    refused(await call('list_checkpoints'));
    refused(await call('review_checkpoint', { id }));
    refused(await call('review_checkpoint', { id: other }));
    refused(await call('save_checkpoint', notes));
    assert.deepEqual(snapshot(base), before);

    if (shared) {
      const stale = spawnSync(process.execPath, [cli, 'mcp', '--cwd', cwd, ...args], { cwd: base, encoding: 'utf8' });
      assert.equal(stale.status, 1);
      assert.match(stale.stderr, /checkpoint changed/);
      assert.doesNotMatch(stale.stderr, /Private/);
    }
    const fresh = connect(t, cwd);
    assert.match((await fresh('review_checkpoint', { id: other })).content[0].text, /Private replacement/);
    renameSync(cwd, join(base, 'second'));
    renameSync(original, cwd);
    refused(await call('list_checkpoints'));
    refused(await fresh('list_checkpoints'));
  });
}

test('a live MCP share stops serving a stale review while portable notes remain available', async t => {
  const cwd = realpathSync.native(mkdtempSync(join(tmpdir(), 'soft landing shared ')));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const store = new RunStore(cwd, 'managed');
  const state = { cwd, status: 'paused', lastTurnCheckpointSaved: true };
  store.checkpoint({ ...notes, source: 'agent' }, state);
  const { args } = sharePreview(cwd, store.id);
  const call = connect(t, cwd, args);
  const request = { id: store.id };
  const read = async () => (await call('review_checkpoint', request)).content[0].text;
  assert.equal(JSON.parse(await read()).managed.unconfirmedActions, 0);

  store.save({ ...state, status: 'running', pendingResumePrompt: 'Private instruction',
    tools: { first: { status: 'outcome-unknown', command: 'Private command' } } });
  const result = await call('review_checkpoint', request);
  assert.equal(result.isError, true);
  assert.match(result.content[0].text, /preview.*reconnect/i);
  assert.doesNotMatch(result.content[0].text, /private|draft|managed|ENOENT|[\\/]/i);
  const portable = JSON.parse((await call('save_checkpoint', { ...notes, goal: 'Shared notes' })).content[0].text);
  const list = JSON.parse((await call('list_checkpoints')).content[0].text);
  assert.deepEqual(list.checkpoints.map(item => item.id), [portable.id]);
  assert.match(list.warning, /preview.*reconnect/i);
  assert.match((await call('review_checkpoint', { id: portable.id })).content[0].text, /Shared notes/);

  // Restoring an old record must not silently restore access on this connection.
  store.save(state);
  assert.match(await read(), /preview.*reconnect/i);
  const fresh = connect(t, cwd, sharePreview(cwd, store.id).args);
  assert.equal((await fresh('review_checkpoint', request)).isError, false);
});

test('a byte-for-byte copy at the same path requires a new sharing preview', t => {
  const base = realpathSync.native(mkdtempSync(join(tmpdir(), 'soft landing copy ')));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const cwd = join(base, 'project'), original = join(base, 'original');
  mkdirSync(cwd);
  new RunStore(cwd, 'managed').checkpoint({ ...notes, source: 'agent' }, { cwd, status: 'paused' });
  const old = sharePreview(cwd, 'managed');
  renameSync(cwd, original);
  cpSync(original, cwd, { recursive: true });
  const fresh = sharePreview(cwd, 'managed');
  assert.deepEqual(fresh.review, old.review);
  assert.throws(() => checkpointTools(cwd, old.args[1]), /checkpoint changed/);
  assert.doesNotThrow(() => checkpointTools(cwd, fresh.args[1]));
});

test('disappearing aliases and missing project roots invalidate the connection even after restoration', t => {
  const base = realpathSync.native(mkdtempSync(join(tmpdir(), 'soft landing alias ')));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const cwd = join(base, 'project'), alias = join(base, 'alias'), moved = join(base, 'moved');
  mkdirSync(cwd);
  symlinkSync(cwd, alias, process.platform === 'win32' ? 'junction' : 'dir');
  for (const folder of [alias, cwd]) {
    const { call } = checkpointTools(folder);
    assert.deepEqual(JSON.parse(call('list_checkpoints', {})).checkpoints, []);
    renameSync(folder, moved);
    assert.throws(() => call('save_checkpoint', notes), /reconnect/i);
    renameSync(moved, folder);
    assert.throws(() => call('list_checkpoints', {}), /reconnect/i);
    assert.deepEqual(readdirSync(cwd), []);
  }
});
