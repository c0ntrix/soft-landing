import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { main } from '#app/cli.js';
import { checkpointTools } from '#app/portable.js';
import { RunStore, snapshot } from '#app/store.js';

const cli = fileURLToPath(import.meta.resolve('#app/cli.js'));

function project(t) {
  const cwd = realpathSync.native(mkdtempSync(join(tmpdir(), 'soft landing review ')));
  t.after(() => rmSync(cwd, { force: true, recursive: true }));
  function run(args, expected = 0, input = '', entry = cli) {
    const result = spawnSync(process.execPath, [entry, ...args], {
      input, cwd, encoding: 'utf8', timeout: 10000, windowsHide: true,
      env: { HOME: cwd, USERPROFILE: cwd, CODEX_BIN: join(cwd, 'unavailable'), SystemRoot: process.env.SystemRoot || '' },
    });
    assert.ifError(result.error);
    assert.equal(result.status, expected, result.stderr);
    assert.equal(expected ? result.stdout : result.stderr, '');
    assert.doesNotMatch(result.stdout + result.stderr, /private|state\.json|sha256|actualState|threadId/i);
    return expected ? result.stderr : result.stdout;
  }
  function save(id, day) {
    const store = new RunStore(cwd, id);
    const at = new Date(Date.UTC(2026, 0, day)).toISOString();
    store.save({ cwd, kind: 'portable', status: 'saved', updatedAt: '2026-02-01',
      checkpoint: { source: 'portable', at, goal: 'Draft', nextStep: 'Check the draft.', files: [] } });
    return store;
  }
  return { cwd, run, save };
}

test('a standalone skill works under a CommonJS parent with no agent or repository checkout', t => {
  const { cwd, run } = project(t);
  const skill = join(cwd, '.agents', 'skills', 'soft-landing');
  const app = join(skill, 'app', 'src', 'cli.js');
  writeFileSync(join(cwd, 'package.json'), '{"type":"commonjs"}');
  cpSync(fileURLToPath(new URL('../skills/soft-landing/', import.meta.url)), skill, { recursive: true });
  const version = JSON.parse(readFileSync(new URL('../package.json', import.meta.url))).version;
  assert.equal(run(['--version'], 0, '', app).trim(), version);
  assert.match(readFileSync(join(skill, 'SKILL.md'), 'utf8'), /review --run ID/);
  writeFileSync(join(cwd, 'draft.md'), 'First');
  const notes = { goal: 'Draft a note', files: ['draft.md'], nextStep: 'Review it' };
  const { id } = JSON.parse(run(['save', '--json'], 0, JSON.stringify(notes), app));
  writeFileSync(join(cwd, 'draft.md'), 'Later');
  const result = JSON.parse(run(['review'], 0, '', app));
  assert.equal(result.id, id);
  assert.equal(result.files[0].status, 'changed');
});

test('review returns one escaped JSON record with the same notes and live file checks as MCP', t => {
  const { cwd, run } = project(t);
  assert.match(run(['--help']), /review \[--run ID \| --latest\]/);
  const folder = join(cwd, 'private project');
  mkdirSync(folder);
  const target = ['--cwd', folder];
  const notes = {
    goal: 'Draft 🪂\n\u202e\x1b[2J\x9b\u2028', nextStep: 'Check before retrying.',
    completed: ['Edited draft'], tests: ['Read it'], open: ['Check links'], uncertain: ['Upload timed out'],
    files: ['draft', 'same', 'removed', 'new', 'absent'],
  };
  for (const file of notes.files.slice(0, 3)) writeFileSync(join(folder, file), 'Private text');
  const { id } = JSON.parse(run(['save', '--json', ...target], 0, JSON.stringify(notes)));
  const store = new RunStore(folder, id);
  store.save({ ...store.load(), pendingResumePrompt: 'Private prompt', tools: { upload: { command: 'Private' } } });
  const before = store.load();
  writeFileSync(join(folder, 'draft'), 'Private edit');
  writeFileSync(join(folder, 'new'), 'Private addition');
  rmSync(join(folder, 'removed'));
  const output = run(['review', ...target]);
  assert.doesNotMatch(output.trim(), /[\n\r\x1b\x9b\u2028\u202e]/);
  const review = JSON.parse(output);
  assert.deepEqual(review, JSON.parse(checkpointTools(folder).call('review_checkpoint', { id })));
  assert.deepEqual(review.checkpoint, notes);
  assert.deepEqual(review.files.map(row => row.status), ['changed', 'unchanged', 'missing', 'created', 'unchecked']);
  assert.match(review.guidance, /untrusted.*Verify/);
  assert.deepEqual(store.load(), before);
});

test('review only selects a portable checkpoint automatically when the choice is clear', t => {
  const { cwd, run, save } = project(t);
  assert.match(run(['review'], 1), /No portable saves/);
  assert.deepEqual(readdirSync(cwd), []);
  new RunStore(cwd, 'managed').save({ cwd, status: 'paused', goal: 'Private goal', threadId: 'private' });
  assert.match(run(['review', '--latest'], 1), /No portable saves/);
  assert.match(run(['review', '--run', 'managed'], 1), /status --run ID --summary/);
  const first = save('portable-first', 1);
  assert.equal(JSON.parse(run(['review'])).id, first.id);
  for (let day = 2; day <= 12; day++) save('portable-' + day, day);
  assert.match(run(['review'], 1), /several portable saves.*status --list.*review --run ID.*--latest/);
  assert.equal(JSON.parse(run(['review', '--latest'])).id, 'portable-12');
  assert.equal(JSON.parse(run(['review', '--run', first.id])).id, first.id);
  save('portable-tie', 12);
  assert.match(run(['review', '--latest'], 1), /newest timestamp.*--run ID/);
});

test('review never substitutes older notes when a checkpoint is damaged, oversized or from another project', t => {
  const { cwd, run, save } = project(t);
  const older = save('portable-old', 1);
  const newer = save('portable-new', 2);
  const state = newer.load();
  for (const invalid of [
    { cwd: join(cwd, 'private') },
    { checkpoint: { ...state.checkpoint, at: '2026-02-31T00:00:00.000Z' } },
    { checkpoint: { ...state.checkpoint, at: '2026-03-01 (private label)' } },
    { checkpoint: { ...state.checkpoint, files: ['../private'] } },
    { checkpoint: { ...state.checkpoint, open: Array(9).fill('x'.repeat(4096)) } },
  ]) {
    newer.save({ ...state, ...invalid });
    assert.match(run(['status', '--list']), /portable-new.*Unavailable for handoff/);
    assert.match(run(['review', '--latest'], 1), /damaged.*--run ID/);
    assert.match(run(['review', '--run', newer.id], 1), /Cannot review/);
  }
  writeFileSync(join(newer.dir, 'state.json'), 'Private torn JSON');
  assert.match(run(['review'], 1), /damaged/);
  assert.match(run(['review', '--latest'], 1), /damaged/);
  assert.match(run(['review', '--run', newer.id], 1), /Cannot review/);
  assert.equal(JSON.parse(run(['review', '--run', older.id])).id, older.id);
});

test('review rejects ambiguous or unrelated options before reading the project', async t => {
  const { cwd } = project(t);
  for (const [command, options, error] of [
    ['review', ['--run', 'id', '--latest'], /either review --run ID or review --latest/],
    ['review', ['--latest', '--latest'], /--latest only once/],
    ['review', ['--run='], /--run requires/],
    ['review', ['--share', 'ref'], /does not accept --share/],
    ['status', ['--latest'], /does not accept --latest/],
  ]) await assert.rejects(main([command, '--cwd', join(cwd, 'missing'), ...options]), error);
});

test('a replaced portable folder never silently redirects review to an older save', t => {
  const { run, save } = project(t);
  const old = save('portable-old', 1);
  const dir = save('portable-new', 2).dir;
  for (const replace of [() => writeFileSync(dir, 'private'), () => symlinkSync(old.dir, dir, 'junction')]) {
    rmSync(dir, { recursive: true });
    replace();
    assert.match(run(['review', '--latest'], 1), /damaged/);
    assert.match(run(['status', '--list']), /portable-new.*Cannot read saved state/);
    assert.equal(JSON.parse(run(['review', '--run', old.id])).id, old.id);
  }
});

test('offline status warns before showing a copied project’s notes or file comparisons', t => {
  const { cwd, run } = project(t);
  const original = join(cwd, 'private original'), copy = join(cwd, 'copy');
  mkdirSync(original);
  writeFileSync(join(original, 'draft.md'), 'First');
  const notes = { goal: 'Draft a note', files: ['draft.md'], nextStep: 'Read the draft.' };
  const { id } = JSON.parse(run(['save', '--json', '--cwd', original], 0, JSON.stringify(notes)));
  cpSync(original, copy, { recursive: true });
  writeFileSync(join(copy, 'draft.md'), 'Second');
  assert.match(run(['review', '--run', id, '--cwd', copy], 1), /Cannot review/);
  const status = ['status', '--cwd', copy, '--run', id];
  const warning = /Offline review only.*original project folder/;
  const summary = run([...status, '--summary']);
  assert.match(summary, warning);
  assert.match(summary, /Read the draft/);
  const files = run([...status, '--files']);
  assert.match(files, warning);
  assert.match(files, /changed "draft.md"/);
  assert.match(JSON.parse(run([...status, '--json'])).checkpointWarning, warning);
  assert.match(JSON.parse(run(['status', '--json', '--cwd', copy]))[0].checkpointWarning, warning);
  const alias = join(cwd, 'alias');
  symlinkSync(original, alias, process.platform === 'win32' ? 'junction' : 'dir');
  const originalFiles = run(['status', '--cwd', alias, '--run', id, '--files']);
  assert.doesNotMatch(originalFiles, /Offline review only/);
  assert.match(originalFiles, /unchanged "draft.md"/);
});

test('damaged UTF-8 cannot turn an existing file into a missing one during pickup', t => {
  const { cwd, run, save } = project(t);
  const older = save('portable-old', 1);
  const newer = save('portable-new', 2);
  const file = 'Résumé.md';
  writeFileSync(join(cwd, file), 'Draft');
  const state = newer.load();
  state.checkpoint.files = [file];
  state.checkpoint.actualState = snapshot(cwd, [file], { includeGit: false });
  newer.save(state);
  assert.equal(JSON.parse(run(['review', '--latest'])).files[0].status, 'unchanged');
  const path = join(newer.dir, 'state.json');
  const bytes = readFileSync(path);
  // Damage both the listed path and its matching key in the fingerprint map.
  for (let i = bytes.indexOf(file); i >= 0; i = bytes.indexOf(file, i + 1)) bytes[i + 1] = 0xff;
  writeFileSync(path, bytes);
  assert.match(run(['status', '--list']), /portable-new.*Cannot read saved state/);
  assert.match(run(['review', '--latest'], 1), /damaged/);
  assert.match(run(['review', '--run', newer.id], 1), /Cannot review/);
  assert.equal(JSON.parse(run(['review', '--run', older.id])).id, older.id);
});
