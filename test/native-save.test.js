import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { main } from '#app/cli.js';
import { checkpointTools } from '#app/portable.js';
import { acquireLock } from '#app/store.js';

const cli = fileURLToPath(new URL('../src/cli.js', import.meta.url));
const notes = { goal: 'Private draft 🪂', nextStep: 'Check the private review.' };

function project(t) {
  const cwd = realpathSync.native(mkdtempSync(join(tmpdir(), 'soft landing save ')));
  t.after(() => rmSync(cwd, { force: true, recursive: true }));
  function run(args, input = '', expected = 0) {
    const result = spawnSync(process.execPath, [cli, ...args], {
      input, cwd, encoding: 'utf8', timeout: 10000, windowsHide: true,
      env: { HOME: cwd, USERPROFILE: cwd, CODEX_BIN: join(cwd, 'unavailable'), SystemRoot: process.env.SystemRoot || '' },
    });
    assert.ifError(result.error);
    assert.equal(result.status, expected, result.stderr);
    if (expected) {
      assert.equal(result.stdout, '');
      assert.doesNotMatch(result.stderr, /private|SyntaxError|state\.json/i);
      return result.stderr;
    }
    assert.equal(result.stderr, '');
    return result.stdout;
  }
  return { cwd, run };
}

test('save creates a new offline checkpoint and prints only a receipt', t => {
  const { cwd, run } = project(t);
  const help = run(['--help']);
  assert.match(help, /save \[--cwd DIRECTORY\] \[--json\]/);
  assert.match(help, /stdin[\s\S]*goal and nextStep[\s\S]*Omit secrets/);
  const receipt = run(['save'], JSON.stringify(notes));
  const { call } = checkpointTools(cwd);
  const [{ id }] = JSON.parse(call('list_checkpoints', {})).checkpoints;
  assert.match(id, /^portable-/);
  assert.match(receipt, /Notes only\. No files listed/);
  const text = readFileSync(join(cwd, '.soft-landing', 'runs', id, 'notes.txt'), 'utf8');
  assert.ok(text.includes(notes.goal) && text.includes(notes.nextStep));
  assert.doesNotMatch(text, /Files at save time|undefined/);
  assert.ok(receipt.includes(`status --run ${id} --summary`));
  assert.doesNotMatch(receipt + run(['status', '--list']), /private|unchecked|sha256|\.soft-landing/i);
  assert.deepEqual(JSON.parse(call('review_checkpoint', { id })).checkpoint, {
    ...notes, completed: [], tests: [], open: [], uncertain: [], files: [],
  });
  const second = run(['save'], JSON.stringify({ ...notes, files: ['private-missing.md'] }));
  assert.doesNotMatch(second, /private/i);
  assert.match(second, /Confirmed absent · 1/);
  assert.doesNotMatch(second, /unchecked|Notes only/);
  assert.equal(JSON.parse(call('list_checkpoints', {})).checkpoints.length, 2);
});

test('save --json in a selected folder round-trips through status and MCP file checks', t => {
  const { cwd, run } = project(t);
  const folder = join(cwd, 'private project');
  mkdirSync(folder);
  const file = join(folder, 'private.md');
  writeFileSync(file, 'Private contents');
  const input = {
    ...notes, completed: ['Edited draft'], tests: ['Checked links'], open: ['Read again'],
    uncertain: ['Review request may have been sent'], files: ['private.md', 'private-missing.md'],
  };
  const target = ['--cwd', folder];
  const receipt = run(['save', '--json', ...target], JSON.stringify(input, null, 2) + '\n');
  assert.doesNotMatch(receipt, /private|sha256|actualState/i);
  assert.equal(existsSync(join(cwd, '.soft-landing')), false);
  const { call } = checkpointTools(folder);
  const [{ id, at }] = JSON.parse(call('list_checkpoints', {})).checkpoints;
  assert.deepEqual(JSON.parse(receipt), { id, at, fingerprintedCount: 1, absentCount: 1, uncheckedCount: 0 });
  const status = ['status', ...target, '--run', id];
  const list = run(['status', ...target, '--list']);
  assert.ok(list.includes(id));
  assert.doesNotMatch(list, /private/i);
  const summary = run([...status, '--summary']);
  assert.match(summary, /Portable save/);
  assert.ok(summary.includes(`Save ID: ${id}`) && summary.includes(`Saved: ${at}`));
  assert.ok(summary.includes(`Saved next step: ${notes.nextStep}`));
  assert.doesNotMatch(summary, /checkpoint/i);
  assert.ok(summary.includes(notes.goal) && summary.includes(input.uncertain[0]));
  assert.match(run([...status, '--files']), /unchanged "private.md"/);
  writeFileSync(file, 'Revised');
  assert.match(run([...status, '--files']), /changed "private.md"\nabsent "private-missing.md"/);
  const review = JSON.parse(call('review_checkpoint', { id }));
  assert.deepEqual(review.checkpoint, input);
  assert.deepEqual(review.files.map(row => row.status), ['changed', 'absent']);
});

test('a receipt counts each path once without exposing the listed files', t => {
  const { cwd, run } = project(t);
  writeFileSync(join(cwd, 'private.txt'), 'draft');
  mkdirSync(join(cwd, 'private-folder'));
  const paths = ['private.txt', 'private-other', 'private-folder'];
  const input = { ...notes, files: [...paths, ...paths, ...paths.map(file => '././' + file)] };
  const result = run(['save', '--json'], JSON.stringify(input));
  assert.doesNotMatch(result, /private/);
  const receipt = JSON.parse(result);
  assert.equal(receipt.fingerprintedCount, 1);
  assert.equal(receipt.absentCount, 1);
  assert.equal(receipt.uncheckedCount, 1);
  const { call } = checkpointTools(cwd);
  const saved = JSON.parse(call('save_checkpoint', input));
  assert.equal(saved.fingerprintedCount, 1);
  assert.deepEqual(saved.absent, ['private-other']);
  assert.deepEqual(saved.unchecked, ['private-folder']);
  const review = JSON.parse(call('review_checkpoint', { id: saved.id }));
  assert.deepEqual(review.checkpoint.files, paths);
  assert.deepEqual(review.files.map(row => row.file), paths);
  const text = run(['save'], JSON.stringify(input));
  assert.match(text, /File fingerprints saved · 1/);
  assert.match(text, /Confirmed absent · 1/);
  assert.match(text, /unchecked files \(1\).*--files/);
  assert.doesNotMatch(text, /private/);
});

test('a later review distinguishes a new receipt from one still absent and never retries the action', t => {
  const { cwd, run } = project(t);
  writeFileSync(join(cwd, 'draft.md'), 'First draft');
  const input = { goal: 'Send one review request', nextStep: 'Check the review queue before retrying.',
    files: ['draft.md', 'receipt.json', 'pending.txt'] };
  const save = JSON.parse(run(['save', '--json'], JSON.stringify(input)));
  assert.equal(save.absentCount, 2);
  writeFileSync(join(cwd, 'draft.md'), 'Human edit');
  writeFileSync(join(cwd, 'receipt.json'), '{"id":"private receipt"}');
  const result = run(['review', '--run', save.id]);
  assert.doesNotMatch(result, /Human edit|private receipt|sha256/);
  const review = JSON.parse(result);
  assert.deepEqual(review.files.map(row => row.status), ['changed', 'created', 'absent']);
  assert.match(review.guidance, /receipt/i);
  assert.deepEqual(review.checkpoint.files, input.files);
  assert.equal(run(['review', '--run', save.id]), result);
  assert.equal(existsSync(join(cwd, 'pending.txt')), false);
});

test('malformed, oversized or unauthorized input never echoes the payload or creates state', t => {
  const { cwd, run } = project(t);
  const valid = JSON.stringify(notes);
  for (const [input, error] of [
    ['', /stdin/], ['{private', /JSON object/], [valid + '\n' + valid, /one .*JSON object/],
    ['{"goal":"private","go\\u0061l":"changed","nextStep":"Check"}', /only once/],
    ['{"goal":"Check","nextStep":"Ask","uncertain":["private"],"uncertain":[]}', /only once/],
    [Buffer.concat([Buffer.from('{"goal":"'), Buffer.of(0xff), Buffer.from('","nextStep":"private"}')]), /UTF-8/],
    ['null', /JSON object/], [`[${valid}]`, /JSON object/], ['{"goal":"private"}', /nextStep/],
    [JSON.stringify({ ...notes, cwd: 'private' }), /optional lists/],
    [JSON.stringify({ ...notes, files: ['../private'] }), /project-relative/],
    [JSON.stringify({ ...notes, tests: 'private' }), /tests/],
    [JSON.stringify({ ...notes, open: Array(9).fill('a'.repeat(4096)) }), /32 KiB/],
    [valid + ' '.repeat(1024 * 1024 + 1 - Buffer.byteLength(valid)), /1 MiB/],
  ]) assert.match(run(['save', '--json'], input, 1), error);
  assert.deepEqual(readdirSync(cwd), []);
});

test('colons, backslashes and quotes inside notes do not count as extra fields', t => {
  const { run } = project(t);
  const goal = 'Check \\"x\\": "goal": :\\\\ before retrying.';
  run(['save', '--json'], JSON.stringify({ ...notes, goal, nextStep: 'Check the review.' }));
  assert.equal(JSON.parse(run(['review'])).checkpoint.goal, goal);
});

test('save accepts only its own options and respects the managed task lock', async t => {
  const { cwd, run } = project(t);
  for (const [args, error] of [
    [['--run', 'managed'], /does not accept --run/], [['--prompt', 'private'], /does not accept --prompt/],
    [['--cwd', cwd], /--cwd only once/], [['--json', '--json'], /--json only once/],
  ]) await assert.rejects(main(['save', '--cwd', cwd, ...args]), error);
  assert.deepEqual(readdirSync(cwd), []);
  const lock = acquireLock(cwd);
  try { assert.match(run(['save'], JSON.stringify(notes), 1), /active task/); }
  finally { lock.release(); }
  assert.deepEqual(JSON.parse(checkpointTools(cwd).call('list_checkpoints', {})).checkpoints, []);
});

test('save rejects interactive or interrupted input and stops at the byte limit', async t => {
  const { cwd, run } = project(t);
  const args = ['save', '--cwd', cwd];
  let input = { isTTY: true };
  t.mock.getter(process, 'stdin', () => input);
  await assert.rejects(main(args), /stdin/);
  const valid = JSON.stringify(notes);
  const limit = Buffer.alloc(1024 * 1024, ' ');
  limit.write(valid);
  input = (async function* () {
    yield limit;
    throw new Error('private read error');
  })();
  await assert.rejects(main(args), error => /Cannot read stdin/.test(error.message) && !/private/.test(error.message));
  input = (async function* () {
    yield limit;
    yield Buffer.from(' ');
    throw new Error('Read past the limit');
  })();
  await assert.rejects(main(args), /1 MiB/);
  assert.deepEqual(readdirSync(cwd), []);
  const receipt = JSON.parse(run(['save', '--json'], limit));
  assert.equal(receipt.uncheckedCount, 0);
});

test('save refuses a replacement project while waiting for stdin', async t => {
  const { cwd } = project(t);
  const selected = join(cwd, 'project');
  const original = join(cwd, 'original');
  mkdirSync(selected);
  t.mock.getter(process, 'stdin', async function* () {
    renameSync(selected, original);
    mkdirSync(selected);
    yield Buffer.from(JSON.stringify(notes));
  });
  await assert.rejects(main(['save', '--cwd', selected]), /Project folder unavailable or changed/);
  assert.deepEqual(readdirSync(selected), []);
  assert.deepEqual(readdirSync(original), []);
});
