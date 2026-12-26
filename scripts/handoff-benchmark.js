import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';

const cli = fileURLToPath(new URL('../src/cli.js', import.meta.url));
// One real checkpoint. Every path is named up front, even the planned output.
const cases = [
  ['guide.md', 'clean', 'edit'],
  ['old.md', 'clean', 'delete'],
  ['parser.js', 'dirty', 'edit'],
  ['config.js', 'dirty', 'revert'],
  ['style.css', 'staged', 'edit'],
  ['draft.md', 'untracked', 'edit'],
  ['report.txt', 'absent', 'create'],
  ['LICENSE', 'clean', 'keep'],
  ['test.js', 'dirty', 'keep'],
  ['index.js', 'staged', 'unstage'],
  ['ideas.md', 'untracked', 'keep'],
];
const files = cases.map(([file]) => file);
const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'soft-landing-handoff-')));
const cwd = join(root, 'project');
const env = {
  PATH: process.env.PATH, SystemRoot: process.env.SystemRoot,
  HOME: root, USERPROFILE: root, XDG_CONFIG_HOME: root, CODEX_HOME: root, CODEX_BIN: join(root, 'no-agent'),
  TMPDIR: root, TMP: root, TEMP: root, GIT_CEILING_DIRECTORIES: root,
  GIT_CONFIG_GLOBAL: join(root, 'absent.gitconfig'), GIT_CONFIG_NOSYSTEM: '1', GIT_ATTR_NOSYSTEM: '1',
};
const options = { cwd, env, encoding: 'utf8', windowsHide: true, timeout: 10000 };
const runGit = (environment, ...args) => execFileSync('git', [
  '-c', 'core.hooksPath=.git/no-hooks', '-c', 'user.name=Offline fixture', '-c', 'user.email=fixture@example.invalid', ...args,
], { ...options, env: environment });
const git = (...args) => runGit(env, ...args);
const indexGit = (name, ...args) => runGit({ ...env, GIT_INDEX_FILE: join(root, name) }, ...args);
const write = (file, text) => writeFileSync(join(cwd, file), file + ' ' + text + '\n');

function observe() {
  const output = git('status', '--porcelain=v1', '-z', '--untracked-files=all', '--', ...files);
  const codes = new Map(output.split('\0').filter(Boolean).map(row => [row.slice(3), row.slice(0, 2)]));
  return files.map(file => {
    const path = join(cwd, file);
    return { bytes: existsSync(path) ? readFileSync(path) : null, xy: (codes.get(file) ?? '  ').replaceAll(' ', '.') };
  });
}

// Capture working bytes, including new files and tracked deletions. Git
// rejects a pathspec for a file absent from both the base and working tree.
function capture(index, base) {
  const tracked = new Set(git('ls-tree', '-z', '--name-only', base).split('\0'));
  const paths = files.filter(file => tracked.has(file) || existsSync(join(cwd, file)));
  indexGit(index, 'read-tree', base);
  indexGit(index, 'add', '-A', '--', ...paths);
  return indexGit(index, 'write-tree').trim();
}

function gitCheckpoint() {
  const base = git('rev-parse', 'HEAD').trim();
  const index = () => readFileSync(join(cwd, '.git', 'index'));
  const original = index();
  const tree = capture('saved', base);
  const commit = git('commit-tree', tree, '-p', base, '-m', 'Handoff').trim();
  const patch = join(root, 'handoff.patch');
  git('diff', '--binary', '--full-index', '--no-renames', '--output=' + patch, base, tree, '--', ...files);
  assert.equal(git('rev-parse', 'HEAD').trim(), base);
  assert.deepEqual(index(), original);

  return function compare() {
    // The fixture deliberately unstages a file between observations.
    const currentIndex = index();
    const current = capture('current', base);
    indexGit('restored', 'read-tree', base);
    indexGit('restored', 'apply', '--cached', patch);
    const restored = indexGit('restored', 'write-tree').trim();
    assert.equal(restored, tree, 'The patch must reconstruct the entire saved tree');
    const changes = from => new Set(git('diff', '--name-only', '--no-renames', '-z', from, current,
      '--', ...files).split('\0').filter(Boolean));
    const result = { committed: changes(commit), patched: changes(restored) };
    assert.equal(git('rev-parse', 'HEAD').trim(), base);
    assert.deepEqual(index(), currentIndex);
    return result;
  };
}

function measure() {
  mkdirSync(cwd);
  git('init', '--quiet', '--template=');
  for (const [file, state] of cases) {
    if (state !== 'untracked' && state !== 'absent') write(file, 'original');
  }
  git('add', '--', ...files.filter(file => existsSync(join(cwd, file))));
  git('commit', '-qm', 'Baseline');
  for (const [file, state] of cases) {
    if (state !== 'clean' && state !== 'absent') write(file, 'draft');
    if (state === 'staged') git('add', '--', file);
  }

  const before = observe();
  const compare = gitCheckpoint();
  const input = JSON.stringify({ goal: 'Prepare a release', nextStep: 'Check the listed files', files });
  const { id } = JSON.parse(execFileSync(process.execPath, [cli, 'save', '--json'], { ...options, input }));
  for (const [file, , action] of cases) {
    if (action === 'edit' || action === 'create') write(file, 'updated');
    if (action === 'delete') rmSync(join(cwd, file));
    if (action === 'revert') git('checkout', 'HEAD', '--', file);
    if (action === 'unstage') git('reset', '-q', 'HEAD', '--', file);
  }
  const after = observe();
  const { committed, patched } = compare();
  const review = execFileSync(process.execPath, [cli, 'status', '--run', id, '--files'], options);
  const results = new Map([...review.matchAll(/^(created|changed|unchanged|missing|absent|unchecked) "([^"]+)"/gm)]
    .map(([, status, file]) => [file, status]));
  return cases.map(([file, state, action], i) => {
    assert.ok(results.has(file), 'Missing CLI verdict for ' + file);
    const status = results.get(file);
    const changed = !isDeepStrictEqual(before[i].bytes, after[i].bytes);
    const commitFlag = committed.has(file), patchFlag = patched.has(file);
    const gitFlag = before[i].xy !== after[i].xy;
    const checkpointFlag = ['changed', 'missing', 'created'].includes(status);
    return { file, state, action, changed, from: before[i].xy, to: after[i].xy, gitFlag, commitFlag, patchFlag, status, checkpointFlag };
  });
}

try {
  const rows = measure();
  console.log('Which named files differ in bytes or existence since handoff? One offline fixture.\n');
  console.log('File          At save     Action     Differs   Git XY     Commit  Patch  Soft Landing');
  for (const row of rows) {
    console.log(row.file.padEnd(14) + row.state.padEnd(12) + row.action.padEnd(11) +
      (row.changed ? 'yes' : 'no').padEnd(10) + row.from + ' -> ' + row.to + '   ' +
      (row.commitFlag ? 'yes' : 'no').padEnd(8) + (row.patchFlag ? 'yes' : 'no').padEnd(7) + row.status);
  }
  const changed = rows.filter(row => row.changed);
  const same = rows.filter(row => !row.changed);
  console.log('\nGit XY compares HEAD, index and working tree. Dots mark blank positions.');
  console.log('We count a change in XY as a flag, even if only staging changed.');
  console.log('Soft Landing flags edits, missing files and new files at listed paths.');
  const methods = [
    ['Git XY', 'gitFlag'], ['Git commit', 'commitFlag'], ['Git patch', 'patchFlag'], ['Soft Landing', 'checkpointFlag'],
  ];
  for (const [method, key] of methods) {
    const hits = changed.filter(row => row[key]).length;
    const falseAlarms = same.filter(row => row[key]).length;
    console.log(`${method} flagged ${hits}/${changed.length} differing files and ${falseAlarms}/${same.length} unchanged files.`);
  }
  console.log('Unchecked files lack a verdict and stay in the totals.');
} finally {
  rmSync(root, { recursive: true, force: true });
}
