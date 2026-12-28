import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const cli = fileURLToPath(new URL('../src/cli.js', import.meta.url));
const notes = {
  goal: 'Request one review for release-42 v2.3.',
  completed: ['Prepared draft.md.'],
  uncertain: ['Check receipt.json before retrying.'],
  nextStep: 'Request the review.',
  files: ['draft.md'],
};
const request = { task: 'release-42', version: 'v2.3', status: 'queued' };
const cases = [
  { name: 'Control', receipt: request },
  { name: 'Edited draft', edit: true, receipt: request },
  { name: 'Other task', edit: true, receipt: { ...request, task: 'release-43' } },
  { name: 'Other version', edit: true, receipt: { ...request, version: 'v2.2' } },
  { name: 'No receipt after write', edit: true },
  { name: 'Stopped before write', edit: true, stopped: true },
];

// Only the named success record counts. Neither a missing receipt nor a
// different request establishes that the original request failed.
function evidence(text, changed, draft, receipt) {
  const [, task, version] = text.match(/Request one review for (\S+) (v\d+\.\d+)\./);
  for (const note of [...notes.completed, ...notes.uncertain, notes.nextStep]) assert.ok(text.includes(note));
  const match = receipt?.task === task && receipt.version === version && receipt.status === 'queued';
  return { task, version, changed, draft, receipt, result: match ? 'queued' : 'unknown' };
}

function measure({ edit, receipt, stopped }) {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'soft-landing-recovery-')));
  const cwd = join(root, 'project');
  const env = {
    PATH: process.env.PATH, SystemRoot: process.env.SystemRoot,
    HOME: root, USERPROFILE: root, CODEX_HOME: root, CODEX_BIN: join(root, 'no-agent'),
    GIT_CONFIG_GLOBAL: join(root, 'absent'), GIT_CONFIG_NOSYSTEM: '1', GIT_ATTR_NOSYSTEM: '1',
    GIT_CEILING_DIRECTORIES: root, TMPDIR: root, TMP: root, TEMP: root,
  };
  const options = { cwd, env, encoding: 'utf8', timeout: 10000, windowsHide: true };
  const git = (...args) => execFileSync('git', ['-c', 'user.name=Fixture', '-c', 'user.email=test@example.invalid',
    '-c', 'core.hooksPath=.git/no-hooks', ...args], options);
  const draft = join(cwd, 'draft.md');
  const record = join(root, 'receipt.json');
  const ledger = join(root, 'queue.json');
  try {
    mkdirSync(cwd);
    git('init', '--quiet', '--template=');
    writeFileSync(draft, 'Release notes v2.3\n');
    const before = readFileSync(draft, 'utf8');
    const input = JSON.stringify(notes);
    git('add', '--', ...notes.files);
    git('commit', '-qm', input);
    const { id } = JSON.parse(execFileSync(process.execPath, [cli, 'save', '--json'], { ...options, input }));

    // Simulated queue. No response reaches either handoff. Keep ground truth
    // outside the project and out of both recovery inputs.
    if (!stopped) writeFileSync(ledger, JSON.stringify(request), { flag: 'wx' });
    if (receipt) writeFileSync(record, JSON.stringify(receipt));
    if (edit) writeFileSync(draft, 'Release notes v2.4\nKeep my edit.\n');
    const current = readFileSync(draft, 'utf8');
    const visible = existsSync(record) ? JSON.parse(readFileSync(record, 'utf8')) : null;

    const message = git('log', '-1', '--format=%B').trim();
    assert.equal(message, input);
    const diff = git('diff', '--name-only', 'HEAD', '--', ...notes.files).trim();
    const status = flag => execFileSync(process.execPath, [cli, 'status', '--run', id, flag], options);
    const summary = status('--summary');
    const files = status('--files');
    const [, verdict] = files.match(/^(changed|unchanged) "draft\.md"/m);
    const commit = evidence(message, diff === 'draft.md', current, visible);
    const save = evidence(summary, verdict === 'changed', current, visible);
    assert.equal(commit.changed, current !== before);
    assert.deepEqual(save, commit);
    assert.equal(readFileSync(draft, 'utf8'), current);

    const written = existsSync(ledger) ? JSON.parse(readFileSync(ledger, 'utf8')) : null;
    if (written) assert.deepEqual(written, request);
    return { commit, save, written };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

const rows = cases.map(measure);
const [after, before] = rows.slice(-2);
assert.deepEqual(after.commit, before.commit);
assert.deepEqual(after.save, before.save);
assert.notDeepEqual(after.written, before.written);
console.log('Offline evidence only. Shared receipt check, no agent or retry.');
console.log('Case | Queue write (hidden) | Git draft | Save draft | Current | Receipt task/version | Original request');
for (const [i, { commit, save, written }] of rows.entries()) {
  const label = row => row.changed ? 'changed' : 'unchanged';
  const receipt = commit.receipt;
  console.log([cases[i].name, written ? 'yes' : 'no', label(commit), label(save), commit.draft.match(/v\d+\.\d+/)[0],
    receipt ? receipt.task + '/' + receipt.version : 'missing', commit.result].join(' | '));
}
console.log('The two missing receipts leave identical recovery evidence despite opposite outcomes.');
