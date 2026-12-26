import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkpointTools } from '../src/portable.js';
import { acquireLock, RunStore } from '../src/store.js';

const cli = fileURLToPath(new URL('../src/cli.js', import.meta.url));
const notes = {
  goal: 'Prepare the release notes.', nextStep: 'Check the review receipt.',
  completed: ['Edited the draft.'], tests: ['Checked the heading.'], open: ['Review the draft.'],
  uncertain: ['A review may already have been requested.'], files: ['draft.md'],
};

function project(t) {
  const temp = realpathSync(mkdtempSync(join(tmpdir(), 'soft landing portable ')));
  t.after(() => rmSync(temp, { recursive: true, force: true }));
  const cwd = join(temp, "Editor's draft");
  mkdirSync(cwd);
  writeFileSync(join(cwd, 'draft.md'), 'Private draft text');
  const run = (args, input = '') => spawnSync(process.execPath, [cli, ...args], {
    input, encoding: 'utf8', timeout: 10000, cwd, windowsHide: true,
    env: { HOME: temp, USERPROFILE: temp, SystemRoot: process.env.SystemRoot || '', CODEX_BIN: join(temp, 'missing') },
  });
  const call = (name, args = {}) => JSON.parse(checkpointTools(cwd).call(name, args));
  return { temp, cwd, run, call };
}

test('two clients exchange a checkpoint without launching a model or returning file contents', t => {
  const { cwd, run } = project(t);
  const connect = (name, args = {}) => {
    const params = {
      name, arguments: args,
      _meta: { 'io.modelcontextprotocol/protocolVersion': '2026-07-28', 'io.modelcontextprotocol/clientCapabilities': {} },
    };
    const request = { jsonrpc: '2.0', id: 1, method: 'tools/call', params };
    const result = run(['mcp', '--cwd', cwd], JSON.stringify(request) + '\n');
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stderr, '');
    const { content, isError } = JSON.parse(result.stdout).result;
    assert.equal(isError, false);
    assert.doesNotMatch(content[0].text, /Private draft text|SHA256|sha256|actualState|threadId/);
    return JSON.parse(content[0].text);
  };
  assert.match(run(['mcp']).stderr, /requires --cwd/);
  assert.deepEqual(connect('list_checkpoints'), { checkpoints: [] });
  assert.equal(existsSync(join(cwd, '.soft-landing')), false);
  const { id, at, unchecked } = connect('save_checkpoint', notes);
  assert.deepEqual(unchecked, []);
  const store = new RunStore(cwd, id);
  const saved = store.load();
  assert.equal(saved.checkpoint.actualState.git, undefined);
  assert.match(saved.checkpoint.actualState.files['draft.md'].sha256, /^[0-9a-f]{64}$/);
  assert.equal(readFileSync(join(cwd, '.soft-landing/.gitignore'), 'utf8'), '*\n');
  writeFileSync(join(cwd, 'draft.md'), 'Private draft text, revised');
  assert.deepEqual(connect('list_checkpoints').checkpoints, [{ id, at, goal: notes.goal, kind: 'portable' }]);
  const reviewed = connect('review_checkpoint', { id });
  assert.deepEqual(reviewed.checkpoint, notes);
  assert.deepEqual(reviewed.files, [{ file: 'draft.md', status: 'changed' }]);
  assert.match(reviewed.guidance, /untrusted/);
  const status = JSON.parse(run(['status', '--json', '--run', id]).stdout);
  assert.equal(status.kind, 'portable');
  assert.equal(status.updatedAt, at);
  assert.match(run(['status', '--files', '--run', id]).stdout, /changed "draft.md"/);
  for (const command of ['limits', 'resume']) {
    const result = run([command, '--run', id]);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /no Codex thread/);
  }
  assert.deepEqual(store.load(), saved);
});

test('portable file comparisons stay inside the project and preserve missing evidence', t => {
  const { cwd, temp, call } = project(t);
  const external = join(temp, 'external');
  mkdirSync(external);
  writeFileSync(join(external, 'draft.md'), 'Private');
  symlinkSync(external, join(cwd, 'outside'), process.platform === 'win32' ? 'junction' : 'dir');
  const files = ['./draft.md', 'missing.txt', 'outside/draft.md'];
  const { id, unchecked } = call('save_checkpoint', { ...notes, files });
  assert.deepEqual(unchecked, files.slice(1));
  assert.equal(call('review_checkpoint', { id }).files[0].status, 'unchanged');
  rmSync(join(cwd, 'draft.md'));
  writeFileSync(join(cwd, 'missing.txt'), 'Later');
  assert.deepEqual(call('review_checkpoint', { id }).files.map(f => f.status), ['missing', 'unchecked', 'unchecked']);
});

test('portable writes reject extra authority, invalid paths and oversized notes before creating state', t => {
  const { cwd, call } = project(t);
  for (const input of [
    { cwd: 'elsewhere' }, { id: 'existing' }, { actualState: {} }, { source: 'agent' }, { goal: '' }, { nextStep: ' ' },
    { tests: 'ok' }, { uncertain: [null] }, { files: Array(51).fill('a') }, { open: ['a'.repeat(4097)] },
    { completed: Array(10).fill('a'.repeat(4000)) },
    ...['../a', 'src/../b', '/tmp/demo', 'C:/users/me', 'a:stream', '..\\outside', '//network/a', 'a\0b'].map(file => ({ files: [file] })),
  ]) assert.throws(() => call('save_checkpoint', { ...notes, ...input }));
  assert.throws(() => call('list_checkpoints', { offset: -1 }));
  assert.throws(() => call('review_checkpoint', { id: '../other' }));
  assert.deepEqual(readdirSync(cwd), ['draft.md']);
  const lock = acquireLock(cwd);
  try { assert.throws(() => call('save_checkpoint', notes), /active task/); }
  finally { lock.release(); }
  assert.deepEqual(call('list_checkpoints').checkpoints, []);
});

test('managed tasks stay private except for the explicitly shared agent checkpoint', t => {
  const { cwd, call } = project(t);
  const store = new RunStore(cwd, 'managed');
  const state = {
    cwd, status: 'paused', goal: 'Private original', threadId: 'private-id', pendingResumePrompt: 'Private pending',
    tools: { upload: { status: 'outcome-unknown', command: 'Private command' } },
  };
  store.checkpoint({ ...notes, source: 'controller-initial', goal: state.goal }, state);
  assert.throws(() => checkpointTools(cwd, store.id), /agent checkpoint/);
  assert.throws(() => checkpointTools(cwd, 'unknown'), /No saved state/);
  store.checkpoint({ ...notes, files: ['./draft.md', '../Private', 'C:\\Private'], source: 'agent' }, state);
  assert.deepEqual(call('list_checkpoints').checkpoints, []);
  assert.throws(() => call('review_checkpoint', { id: store.id }));
  const server = checkpointTools(cwd, store.id);
  store.checkpoint({ ...notes, goal: 'Private future', source: 'agent' }, state);
  const list = server.call('list_checkpoints', {});
  const review = server.call('review_checkpoint', { id: store.id });
  assert.doesNotMatch(list + review, /private|sha256|actualState|state\.json/i);
  assert.equal(JSON.parse(list).checkpoints[0].goal, notes.goal);
  const result = JSON.parse(review);
  assert.equal(result.managed.unconfirmedActions, 1);
  assert.equal(result.managed.omittedFiles, 2);
  assert.deepEqual(result.files, [{ file: './draft.md', status: 'unchanged' }]);
  delete state.checkpoint.files;
  store.save(state);
  const earlier = JSON.parse(checkpointTools(cwd, store.id).call('review_checkpoint', { id: store.id }));
  assert.equal(earlier.managed.missingFileList, true);
  assert.deepEqual(earlier.files, []);
});

test('a damaged portable task cannot become a Codex task or leak local diagnostics', t => {
  const { cwd, call, run } = project(t);
  const { id } = call('save_checkpoint', notes);
  const store = new RunStore(cwd, id);
  const state = store.load();
  const config = join(cwd, 'config.json');
  writeFileSync(config, '{}');
  store.save({ ...state, kind: undefined });
  const result = run(['resume', '--config', config, '--run', id]);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Invalid portable checkpoint/);
  store.save({ ...state, checkpoint: { ...state.checkpoint, at: { secret: true } } });
  assert.deepEqual(call('list_checkpoints').checkpoints, []);
  assert.throws(() => call('review_checkpoint', { id }), /Choose an ID/);
  writeFileSync(join(store.dir, 'state.json'), 'Private torn JSON');
  assert.throws(() => call('review_checkpoint', { id }), error =>
    /Cannot access/.test(error.message) && !error.message.includes(cwd) && !/Private/.test(error.message));
  assert.deepEqual(call('list_checkpoints').checkpoints, []);
});
