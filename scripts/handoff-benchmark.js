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
const git = (...args) => execFileSync('git', ['-c', 'core.hooksPath=.git/no-hooks', ...args], options);
const write = (file, text) => writeFileSync(join(cwd, file), file + ' ' + text + '\n');

function observe() {
  const output = git('status', '--porcelain=v1', '-z', '--untracked-files=all', '--', ...files);
  const codes = new Map(output.split('\0').filter(Boolean).map(row => [row.slice(3), row.slice(0, 2)]));
  return files.map(file => {
    const path = join(cwd, file);
    return { bytes: existsSync(path) ? readFileSync(path) : null, xy: (codes.get(file) ?? '  ').replaceAll(' ', '.') };
  });
}

function measure() {
  mkdirSync(cwd);
  git('init', '--quiet', '--template=');
  for (const [file, state] of cases) {
    if (state !== 'untracked' && state !== 'absent') write(file, 'original');
  }
  git('add', '.');
  git('-c', 'user.name=Offline fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-qm', 'Baseline');
  for (const [file, state] of cases) {
    if (state !== 'clean' && state !== 'absent') write(file, 'draft');
    if (state === 'staged') git('add', '--', file);
  }

  const before = observe();
  const input = JSON.stringify({ goal: 'Prepare a release', nextStep: 'Check the listed files', files });
  const { id } = JSON.parse(execFileSync(process.execPath, [cli, 'save', '--json'], { ...options, input }));
  for (const [file, , action] of cases) {
    if (action === 'edit' || action === 'create') write(file, 'updated');
    if (action === 'delete') rmSync(join(cwd, file));
    if (action === 'revert') git('checkout', 'HEAD', '--', file);
    if (action === 'unstage') git('reset', '-q', 'HEAD', '--', file);
  }
  const after = observe();
  const review = execFileSync(process.execPath, [cli, 'status', '--run', id, '--files'], options);
  const results = new Map([...review.matchAll(/^(created|changed|unchanged|missing|unchecked) "([^"]+)"/gm)]
    .map(([, status, file]) => [file, status]));
  return cases.map(([file, state, action], i) => {
    assert.ok(results.has(file), 'Missing CLI verdict for ' + file);
    const status = results.get(file);
    const changed = !isDeepStrictEqual(before[i].bytes, after[i].bytes);
    const gitFlag = before[i].xy !== after[i].xy;
    const checkpointFlag = ['changed', 'missing', 'created'].includes(status);
    return { file, state, action, changed, from: before[i].xy, to: after[i].xy, gitFlag, status, checkpointFlag };
  });
}

try {
  const rows = measure();
  console.log('Which named files differ in bytes or existence since handoff? One offline fixture.\n');
  console.log('File          At save     Action     Differs   Git XY     Soft Landing');
  for (const row of rows) {
    console.log(row.file.padEnd(14) + row.state.padEnd(12) + row.action.padEnd(11) +
      (row.changed ? 'yes' : 'no').padEnd(10) + row.from + ' -> ' + row.to + '   ' + row.status);
  }
  const changed = rows.filter(row => row.changed);
  const same = rows.filter(row => !row.changed);
  console.log('\nGit XY compares HEAD, index and working tree. Dots mark blank positions.');
  console.log('We count a change in XY as a flag, even if only staging changed.');
  console.log('Soft Landing flags edits, missing files and new files at listed paths.');
  for (const [method, key] of [['Git XY', 'gitFlag'], ['Soft Landing', 'checkpointFlag']]) {
    const hits = changed.filter(row => row[key]).length;
    const falseAlarms = same.filter(row => row[key]).length;
    console.log(`${method} flagged ${hits}/${changed.length} differing files and ${falseAlarms}/${same.length} unchanged files.`);
  }
  console.log('Unchecked files lack a verdict and stay in the totals.');
} finally {
  rmSync(root, { recursive: true, force: true });
}
