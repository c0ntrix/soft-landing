import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { hash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, truncateSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkpointTools, sharePreview } from '#app/portable.js';
import { inspectCheckpointFiles, RunStore, snapshot } from '#app/store.js';

function workspace(t) {
  const cwd = realpathSync.native(mkdtempSync(join(tmpdir(), 'landing-created-')));
  t.after(() => rmSync(cwd, { force: true, recursive: true }));
  return cwd;
}

const notes = { goal: 'Write the report', nextStep: 'Check the report' };
const capture = (cwd, files) => ({ files, actualState: snapshot(cwd, files, { includeGit: false }) });

test('portable review and CLI flag a newly created file without disclosing its contents or hash', t => {
  const cwd = workspace(t);
  const file = './reports/new/report.md';
  const { call } = checkpointTools(cwd);
  const { id, absent, unchecked } = JSON.parse(call('save_checkpoint', { ...notes, files: [file] }));
  assert.deepEqual(absent, [file]);
  assert.deepEqual(unchecked, []);
  const review = () => JSON.parse(call('review_checkpoint', { id })).files;
  assert.deepEqual(review(), [{ file, status: 'absent' }]);
  mkdirSync(join(cwd, 'reports/new'), { recursive: true });
  writeFileSync(join(cwd, file), 'Private report');
  assert.deepEqual(review(), [{ file, status: 'created' }]);
  const cli = fileURLToPath(new URL('../src/cli.js', import.meta.url));
  const result = spawnSync(process.execPath, [cli, 'status', '--run', id, '--files'], {
    cwd, timeout: 10000, encoding: 'utf8', windowsHide: true,
    env: { HOME: cwd, USERPROFILE: cwd, CODEX_BIN: join(cwd, 'unavailable'), SystemRoot: process.env.SystemRoot || '' },
  });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout.trim(), 'Files compared with this save\ncreated "' + file + '"');
});

test('managed approvals distinguish successive versions of a new file, including after sharing', t => {
  const cwd = workspace(t), file = 'report.md';
  const store = new RunStore(cwd);
  store.checkpoint({ ...notes, source: 'agent', files: [file] }, { cwd, status: 'paused' }, { includeGit: false });
  const { checkpoint } = store.load();
  const { args } = sharePreview(cwd, store.id);
  const { call } = checkpointTools(cwd, args[1]);
  for (const text of ['Draft A', 'Draft B']) {
    writeFileSync(join(cwd, file), text);
    const [current] = inspectCheckpointFiles(cwd, checkpoint);
    assert.deepEqual(current, { file, status: 'created', ...capture(cwd, [file]).actualState.files[file] });
    assert.equal(current.sha256, hash('sha256', text));
    assert.equal(current.targetHash, hash('sha256', file));
    assert.deepEqual(JSON.parse(call('review_checkpoint', { id: store.id })).files, [{ file, status: 'created' }]);
  }
  assert.deepEqual(store.load().checkpoint, checkpoint);
});

test('switching a release link cannot turn an old receipt into a new one or hide a real receipt', t => {
  const cwd = workspace(t);
  const current = join(cwd, 'current');
  const redirect = folder => {
    rmSync(current, { force: true });
    symlinkSync(join(cwd, folder), current, process.platform === 'win32' ? 'junction' : 'dir');
  };
  mkdirSync(join(cwd, 'v22'));
  mkdirSync(join(cwd, 'v23'));
  writeFileSync(join(cwd, 'v22/review.json'), 'R-158');
  redirect('v23');
  const file = 'current/review.json';
  const { call } = checkpointTools(cwd);
  const { id, absent } = JSON.parse(call('save_checkpoint', { ...notes, files: [file] }));
  assert.deepEqual(absent, [file]);
  const review = () => JSON.parse(call('review_checkpoint', { id })).files;
  assert.deepEqual(review(), [{ file, status: 'absent' }]);
  const redirected = [{ file, status: 'unchecked', reason: 'resolved path changed' }];
  redirect('v22');
  assert.deepEqual(review(), redirected);
  const legacy = { files: [file], actualState: { files: { [file]: 'absent inside workspace' } } };
  assert.deepEqual(inspectCheckpointFiles(cwd, legacy), [
    { file, status: 'unchecked', reason: 'no saved link destination' },
  ]);
  rmSync(join(cwd, 'v22/review.json'));
  writeFileSync(join(cwd, 'v23/review.json'), 'R-159');
  assert.deepEqual(review(), redirected);
  redirect('v23');
  assert.deepEqual(review(), [{ file, status: 'created' }]);
  const existing = capture(cwd, [file]);
  redirect('v22');
  assert.deepEqual(inspectCheckpointFiles(cwd, existing), redirected);
});

test('an existing directory keeps its name when the filesystem folds case', t => {
  const cwd = workspace(t);
  mkdirSync(join(cwd, 'Reports'));
  const saved = capture(cwd, ['reports/new']);
  writeFileSync(join(cwd, 'Reports/new'), 'ok');
  const expected = existsSync(join(cwd, 'reports/new')) ? 'created' : 'absent';
  assert.equal(inspectCheckpointFiles(cwd, saved)[0].status, expected);
});

test('a missing folder that becomes a link cannot prove creation, even in a shared save', t => {
  const cwd = workspace(t), file = 'out/new.txt';
  const store = new RunStore(cwd);
  mkdirSync(join(cwd, 'earlier'));
  writeFileSync(join(cwd, 'earlier/new.txt'), 'old');
  store.checkpoint({ ...notes, source: 'agent', files: [file] }, { cwd, status: 'paused' }, { includeGit: false });
  const { args } = sharePreview(cwd, store.id);
  const { call } = checkpointTools(cwd, args[1]);
  symlinkSync(join(cwd, 'earlier'), join(cwd, 'out'), process.platform === 'win32' ? 'junction' : 'dir');
  assert.deepEqual(JSON.parse(call('review_checkpoint', { id: store.id })).files, [
    { file, status: 'unchecked', reason: 'resolved path changed' },
  ]);
});

test('older confirmed absences still work and invalid destination hashes fail closed', t => {
  const cwd = workspace(t), file = 'draft.md';
  const saved = capture(cwd, [file]);
  const previous = saved.actualState.files[file];
  assert.deepEqual(previous, { absent: true, targetHash: hash('sha256', file) });
  writeFileSync(join(cwd, file), 'new');
  for (const targetHash of [null, undefined, 'invalid', [previous.targetHash]]) {
    saved.actualState.files[file] = { ...previous, targetHash };
    assert.equal(inspectCheckpointFiles(cwd, saved)[0].status, 'unchecked');
  }
  saved.actualState.files[file] = 'absent inside workspace';
  assert.equal(inspectCheckpointFiles(cwd, saved)[0].status, 'created');
});

test('legacy, unchecked and out-of-limit entries cannot establish creation', t => {
  const cwd = workspace(t), file = 'report.md';
  writeFileSync(join(cwd, file), 'draft');
  for (const previous of ['missing', 'unreadable', undefined, {}, { sha256: 'invalid' }]) {
    const saved = { files: [file], actualState: { files: { [file]: previous } } };
    assert.deepEqual(inspectCheckpointFiles(cwd, saved), [{ file, status: 'unchecked', reason: 'no saved fingerprint' }]);
  }
  rmSync(join(cwd, file));
  const saved = capture(cwd, Array(201).fill(file));
  writeFileSync(join(cwd, file), 'draft');
  const rows = inspectCheckpointFiles(cwd, saved);
  assert.equal(rows[199].status, 'created');
  assert.deepEqual(rows[200], { file, status: 'unchecked', reason: '200-file limit' });
  writeFileSync(join(cwd, '0'), 'draft');
  const malformed = { files: ['0'], actualState: { files: [saved.actualState.files[file]] } };
  assert.equal(inspectCheckpointFiles(cwd, malformed)[0].status, 'unchecked');
});

test('external links at either check and files outside the size bound remain unchecked', t => {
  const cwd = workspace(t), outside = workspace(t);
  const type = process.platform === 'win32' ? 'junction' : 'dir';
  symlinkSync(outside, join(cwd, 'external'), type);
  const saved = capture(cwd, ['external/new', 'later/new', 'large', 'directory']);
  rmSync(join(cwd, 'external'));
  mkdirSync(join(cwd, 'external'));
  writeFileSync(join(cwd, 'external/new'), 'local');
  writeFileSync(join(outside, 'new'), 'private');
  symlinkSync(outside, join(cwd, 'later'), type);
  writeFileSync(join(cwd, 'large'), '');
  truncateSync(join(cwd, 'large'), 5 * 1024 * 1024 + 1);
  mkdirSync(join(cwd, 'directory'));
  for (const row of inspectCheckpointFiles(cwd, saved)) assert.equal(row.status, 'unchecked', row.file);
});

test('dangling links and unresolved parent segments cannot establish absence', { skip: process.platform === 'win32' }, t => {
  const cwd = workspace(t);
  symlinkSync('target', join(cwd, 'link'));
  writeFileSync(join(cwd, 'existing'), 'existing');
  const saved = capture(cwd, ['link', 'link//child', 'missing/../existing']);
  writeFileSync(join(cwd, 'target'), 'local');
  mkdirSync(join(cwd, 'missing'));
  assert.equal(inspectCheckpointFiles(cwd, saved)[0].status, 'unchecked');
  rmSync(join(cwd, 'target'));
  mkdirSync(join(cwd, 'target'));
  writeFileSync(join(cwd, 'target/child'), 'local');
  for (const row of inspectCheckpointFiles(cwd, saved)) assert.equal(row.status, 'unchecked', row.file);
});

test('creation checks follow links before parent segments and reject paths that leave and reenter', {
  skip: process.platform === 'win32',
}, t => {
  const cwd = workspace(t), outside = workspace(t);
  mkdirSync(join(cwd, 'src/bin'), { recursive: true });
  mkdirSync(join(outside, 'bin'));
  symlinkSync('src/bin', join(cwd, 'bin'));
  symlinkSync(join(outside, 'bin'), join(cwd, 'external'));
  writeFileSync(join(cwd, 'report'), 'unrelated');
  const saved = capture(cwd, ['bin/../report', 'external/../report', 'later/report']);
  writeFileSync(join(cwd, 'src/report'), 'created');
  rmSync(join(cwd, 'external'));
  symlinkSync('src/bin', join(cwd, 'external'));
  symlinkSync(outside, join(cwd, 'later'));
  symlinkSync(join(cwd, 'report'), join(outside, 'report'));
  const [local, escaped, returned] = inspectCheckpointFiles(cwd, saved);
  assert.deepEqual(local, { file: 'bin/../report', status: 'created', ...capture(cwd, ['src/report']).actualState.files['src/report'] });
  assert.equal(local.sha256, hash('sha256', 'created'));
  assert.equal(local.targetHash, hash('sha256', 'src/report'));
  assert.equal(escaped.status, 'unchecked');
  assert.equal(returned.status, 'unchecked');
});
