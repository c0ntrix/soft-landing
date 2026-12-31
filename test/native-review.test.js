import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, cpSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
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
  function launch(args, input = '', entry = cli, from = cwd) {
    const result = spawnSync(process.execPath, [entry, ...args], {
      input, cwd: from, encoding: 'utf8', timeout: 10000, windowsHide: true,
      env: { HOME: cwd, USERPROFILE: cwd, CODEX_BIN: join(cwd, 'unavailable'), SystemRoot: process.env.SystemRoot || '' },
    });
    assert.ifError(result.error);
    return result;
  }
  function run(args, expected = 0, input = '', entry = cli) {
    const result = launch(args, input, entry);
    assert.equal(result.status, expected, result.stderr);
    assert.equal(expected ? result.stdout : result.stderr, '');
    assert.doesNotMatch(result.stdout + result.stderr, /private|state\.json|sha256|targetHash|executeBits|actualState|threadId/i);
    return expected ? result.stderr : result.stdout;
  }
  function save(id, day, changes = {}) {
    const store = new RunStore(cwd, id);
    const at = new Date(Date.UTC(2026, 0, day)).toISOString();
    store.save({ cwd, kind: 'portable', status: 'saved', updatedAt: '2026-02-01',
      checkpoint: { source: 'portable', at, goal: 'Draft', nextStep: 'Check the draft.', files: [], ...changes } });
    return store;
  }
  return { cwd, launch, run, save };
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

test('review explains a new link destination and lost permissions without exposing the targets',
  { skip: process.platform === 'win32' }, t => {
    const { cwd, run } = project(t);
    const script = join(cwd, 'build');
    const link = join(cwd, 'current');
    for (const file of ['build', 'private-a', 'private-b']) writeFileSync(join(cwd, file), 'Private text');
    chmodSync(script, 0o755);
    symlinkSync('private-a', link);
    const notes = { goal: 'Build', nextStep: 'Check the result', files: ['build', 'current'] };
    const { id } = JSON.parse(run(['save', '--json'], 0, JSON.stringify(notes)));
    chmodSync(script, 0o644);
    rmSync(link);
    symlinkSync('private-b', link);
    const result = JSON.parse(run(['review', '--run', id]));
    assert.deepEqual(result.files, [
      { file: 'build', status: 'changed', reason: 'execute permissions changed' },
      { file: 'current', status: 'changed', reason: 'resolved path changed' },
    ]);
    const client = checkpointTools(cwd);
    assert.deepEqual(JSON.parse(client.call('review_checkpoint', { id })).files, result.files);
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
  for (const extra of [[], ['--json']]) {
    const status = run(['status', '--run', id, ...extra, ...target]);
    assert.doesNotMatch(status, /[\x1b\x9b\u2028\u202e]/);
    assert.equal(JSON.parse(status).goal, notes.goal);
  }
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
  assert.deepEqual(review.files.map(row => row.status), ['changed', 'unchanged', 'missing', 'created', 'absent']);
  assert.match(review.guidance, /untrusted.*Verify/);
  assert.deepEqual(store.load(), before);
});

test('file reviews keep directional marks visible and distinguish similar filenames', t => {
  const { cwd, run } = project(t);
  const files = ['draft.md', 'draft\u202c.md', 'notes\u200b.md', 'メニュー.md'];
  for (const file of files) writeFileSync(join(cwd, file), 'First');
  const notes = { goal: 'Draft', nextStep: 'Check the review.', files };
  const { id } = JSON.parse(run(['save', '--json'], 0, JSON.stringify(notes)));
  writeFileSync(join(cwd, files[1]), 'Later');
  const status = run(['status', '--run', id, '--files']);
  const preview = run(['status', '--pick'], 0, '1\n');
  const review = run(['review', '--run', id]);
  for (const output of [status, preview, review]) {
    assert.doesNotMatch(output, /[\u202c\u200b]/);
    assert.match(output, /"draft\\u202c\.md"/);
    assert.match(output, /"notes\\u200b\.md"/);
    assert.match(output, /メニュー\.md/);
  }
  assert.match(status, /\nunchanged "draft\.md"\r?\nchanged "draft\\u202c\.md"/);
  assert.match(preview, /Unchanged +draft\.md\r?\nChanged +"draft\\u202c\.md"/);
  assert.deepEqual(JSON.parse(review).files.map(item => item.file), files);
});

test('review --list pages through portable goals only and never creates a save', t => {
  const { cwd, run, save } = project(t);
  assert.match(run(['--help']), /review --list \[--offset N\]/);
  const list = (...args) => JSON.parse(run(['review', '--list', ...args]));
  assert.deepEqual(list(), { checkpoints: [] });
  assert.deepEqual(readdirSync(cwd), []);
  new RunStore(cwd, 'managed').save({ cwd, status: 'paused', goal: 'Private task', threadId: 'private' });
  assert.deepEqual(list(), { checkpoints: [] });
  for (let day = 1; day <= 12; day++) save('portable-' + day, day);
  const { call } = checkpointTools(cwd);
  const page = list();
  assert.deepEqual(page, JSON.parse(call('list_checkpoints', {})));
  assert.deepEqual(page.checkpoints.map(row => row.id), Array.from({ length: 10 }, (_, i) => 'portable-' + (12 - i)));
  assert.equal(page.nextOffset, 10);
  assert.deepEqual(list('--offset=0'), page);
  const last = list('--offset', String(page.nextOffset));
  assert.deepEqual(last, JSON.parse(call('list_checkpoints', { offset: 10 })));
  assert.deepEqual(last.checkpoints.map(row => row.id), ['portable-2', 'portable-1']);
  assert.equal(last.nextOffset, undefined);
  assert.deepEqual(list('--offset', '12'), { checkpoints: [] });
});

test('review --list escapes and bounds goal previews without revealing other notes or paths', t => {
  const { cwd, run } = project(t);
  const folder = join(cwd, 'private project');
  mkdirSync(folder);
  const target = ['--cwd', folder];
  const preview = 'Login\n\u202e\x1b[2J\x9b\u2028'.padEnd(199, '.') + '🪂';
  const notes = { goal: preview + 'Private tail', nextStep: 'Private step', files: ['private.md'] };
  const { id, at } = JSON.parse(run(['save', '--json', ...target], 0, JSON.stringify(notes)));
  const output = run(['review', '--list', ...target]);
  assert.doesNotMatch(output.trim(), /[\n\r\x1b\x9b\u2028\u202e]/);
  assert.deepEqual(JSON.parse(output), { checkpoints: [{ id, at, goal: preview, goalTruncated: true, kind: 'portable' }] });
  assert.doesNotMatch(run(['status', '--list', ...target]), /Login/);
});

test('a nested tool can save and review in the selected folder without reading either neighbor', t => {
  const { cwd, run, launch } = project(t);
  const sub = join(cwd, 'packages', 'api');
  mkdirSync(sub, { recursive: true });
  writeFileSync(join(sub, 'draft.md'), 'No edits');
  const notes = { goal: 'Submit for review', files: ['packages/api/draft.md'], nextStep: 'Submit once.' };
  const first = JSON.parse(run(['save', '--json'], 0, JSON.stringify(notes)));
  const other = JSON.parse(run(['save', '--json', '--cwd', sub], 0,
    JSON.stringify({ ...notes, files: ['draft.md'], nextStep: 'Separate subproject.' })));
  const miss = run(['review', '--run', other.id], 1);
  assert.match(miss, /original project folder.*--cwd.*Subfolders/);
  const initial = run(['review', '--run', first.id]);
  assert.match(initial, /Only this folder.*Unchanged files/);
  assert.ok(!initial.includes(other.id));
  const fromTool = (args, data) => {
    const result = launch([...args, '--cwd', cwd], data, cli, sub);
    assert.equal(result.status, 0, result.stderr);
    assert.ok(!result.stdout.includes(other.id));
    assert.doesNotMatch(result.stdout, /Separate subproject/);
    return JSON.parse(result.stdout);
  };
  const second = fromTool(['save', '--json'], JSON.stringify({ ...notes, nextStep: 'Request C-31 queued.' }));
  assert.equal(second.fingerprintedCount, 1);
  const reviewed = fromTool(['review', '--run', first.id]);
  assert.equal(reviewed.id, first.id);
  assert.ok(reviewed.guidance.includes(second.id));
  assert.equal(reviewed.files[0].status, 'unchanged');
  assert.equal(reviewed.checkpoint.nextStep, notes.nextStep);
  assert.doesNotMatch(JSON.stringify(reviewed), /C-31/);
  const nested = JSON.parse(run(['review', '--list', '--cwd', sub]));
  assert.deepEqual(nested.checkpoints.map(entry => entry.id), [other.id]);
});

test('a later save for the same goal is visible even if the reply was lost and the files match', t => {
  const { cwd, run, save } = project(t);
  const { call } = checkpointTools(cwd);
  t.mock.timers.enable({ apis: ['Date'], now: Date.UTC(2026, 0, 1) });
  writeFileSync(join(cwd, 'draft.md'), 'No changes');
  const goal = 'Check the review request';
  const file = ['draft.md'];
  const { id } = JSON.parse(call('save_checkpoint', { goal, nextStep: 'Submit the request.', files: file }));
  const first = new RunStore(cwd, id);
  const earlier = first.load();
  assert.equal(earlier.checkpoint.observedUntil, earlier.checkpoint.at);
  t.mock.timers.setTime(Date.UTC(2026, 0, 2));
  const later = JSON.parse(call('save_checkpoint', { goal, nextStep: 'Do not submit again. Receipt R-158.', files: file }));
  // A list of only the most recent page misses both saves.
  for (let day = 3; day <= 13; day++) save('portable-unrelated-' + day, day);
  assert.ok(JSON.parse(call('list_checkpoints', {})).checkpoints.every(entry => entry.goal !== goal));
  const result = run(['review', '--run', id]);
  const review = JSON.parse(result);
  assert.deepEqual(review, JSON.parse(call('review_checkpoint', { id })));
  assert.equal(review.id, id);
  assert.equal(review.files[0].status, 'unchanged');
  assert.equal(review.checkpoint.nextStep, 'Submit the request.');
  for (const output of [review.guidance, run(['status', '--run', id, '--summary']),
    JSON.parse(run(['status', '--run', id, '--json'])).checkpointWarning]) {
    assert.match(output, /later save.*same goal/i);
    assert.ok(output.includes(later.id));
    assert.ok(output.includes(later.at));
    assert.match(output, /verify.*before repeating/i);
    assert.doesNotMatch(output, /R-158|unrelated|Do not submit/);
  }
  assert.doesNotMatch(result, /R-158|unrelated|Do not submit/);
  assert.doesNotMatch(run(['review', '--run', later.id]), /later save|overlap/i);
  assert.deepEqual(first.load(), earlier);
});

test('overlapping saves warn in both directions without changing the selected notes or list order', t => {
  const { cwd, run, save } = project(t);
  const { call } = checkpointTools(cwd);
  const slow = save('portable-slow', 1, {
    observedUntil: '2026-01-04T00:00:00.000Z', nextStep: 'Check receipt R-158.', files: ['receipt.json'],
  });
  const fast = save('portable-fast', 2, { observedUntil: '2026-01-03T00:00:00.000Z' });
  assert.deepEqual(JSON.parse(run(['review', '--list'])).checkpoints.map(row => row.id), [fast.id, slow.id]);
  const latest = run(['review', '--latest']);
  assert.doesNotMatch(latest, /R-158|receipt\.json|observedUntil/);
  for (const [selected, peer] of [[fast, slow], [slow, fast]]) {
    const output = run(['review', '--run', selected.id]);
    if (selected === fast) assert.equal(output, latest);
    const review = JSON.parse(output);
    assert.deepEqual(review, JSON.parse(call('review_checkpoint', { id: selected.id })));
    assert.equal(review.id, selected.id);
    assert.equal(review.checkpoint.nextStep, selected.load().checkpoint.nextStep);
    assert.match(review.guidance, /overlap.*same goal/i);
    assert.ok(review.guidance.includes(peer.id));
    assert.ok(review.guidance.includes(peer.load().checkpoint.at));
    assert.doesNotMatch(review.guidance, /later save/i);
    assert.match(review.guidance, /verify.*before repeating/i);
  }
});

test('same-goal warnings use the complete goal and never choose between tied saves', t => {
  const { cwd, run, save } = project(t);
  const goal = 'Draft '.repeat(39);
  function draft(id, day, changes = {}, location = cwd) {
    const store = save('portable-' + id, day);
    const state = store.load();
    store.save({ ...state, cwd: location, checkpoint: { ...state.checkpoint, goal, ...changes } });
    return store.id;
  }
  const id = draft('selected', 1);
  const review = () => JSON.parse(run(['review', '--run', id])).guidance;
  draft('other', 7, { goal: goal + 'another task' });
  draft('moved', 6, {}, join(cwd, 'another-folder'));
  draft('broken', 5, { nextStep: '' });
  draft('invalid', 4, { at: '2026-02-31T00:00:00.000Z' });
  draft('legacy', 0, { actualState: { at: '2026-03-01T00:00:00.000Z' } });
  draft('bad-end', 0, { observedUntil: '2026-02-31T00:00:00.000Z' });
  new RunStore(cwd, 'managed').save({ cwd, goal, status: 'paused', checkpoint: { goal, at: '2026-03-01' } });
  assert.doesNotMatch(review(), /same goal|portable-|managed/);
  draft('touch', 0, { observedUntil: '2026-01-01T00:00:00.000Z' });
  assert.match(review(), /overlap.*portable-touch/i);
  draft('touch-again', 0, { observedUntil: '2026-01-01T00:00:00.000Z' });
  assert.match(review(), /several saves.*overlap/i);
  assert.doesNotMatch(review(), /portable-|latest timestamp/i);
  draft('peer', 1);
  assert.match(review(), /same goal and timestamp.*portable-peer.*order is unknown/i);
  assert.doesNotMatch(review(), /later save/i);
  draft('one', 2);
  assert.match(review(), /later save.*portable-one/i);
  assert.doesNotMatch(review(), /portable-peer/i);
  draft('two', 2);
  assert.match(review(), /same goal.*share.*timestamp/i);
  assert.doesNotMatch(review(), /portable-/);
});

test('an oversized neighboring record cannot swamp a targeted review', t => {
  const { run, save } = project(t);
  const selected = save('portable-first', 1);
  const broken = save('portable-giant', 2);
  broken.save({ ...broken.load(), padding: 'x'.repeat(1024 * 1024) });
  const result = run(['review', '--run', selected.id]);
  assert.equal(JSON.parse(result).id, selected.id);
  assert.doesNotMatch(result, /portable-giant/);
  assert.match(JSON.parse(result).guidance, /Could not check every save/);
  const page = JSON.parse(run(['review', '--list']));
  assert.deepEqual(page.checkpoints.map(entry => entry.id), [selected.id]);
  assert.match(page.warning, /damaged/);
  assert.match(run(['review', '--latest'], 1), /damaged/);
});

test('the offline picker warns without substituting a later matching save', t => {
  const { run, save } = project(t);
  const first = save('portable-first', 1);
  const second = save('portable-second', 2);
  const output = run(['status', '--pick'], 0, '2\n');
  assert.ok(output.includes('Save ID: ' + first.id));
  assert.match(output, /later save.*same goal/i);
  assert.ok(output.includes(second.id));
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
  assert.match(run(['review'], 1), /several portable saves.*status --list.*review --list.*review --run ID.*--latest/);
  assert.equal(JSON.parse(run(['review', '--latest'])).id, 'portable-12');
  assert.equal(JSON.parse(run(['review', '--run', first.id])).id, first.id);
  save('portable-tie', 12);
  assert.match(run(['review', '--latest'], 1), /newest timestamp.*--run ID/);
  const { checkpoints } = JSON.parse(run(['review', '--list']));
  assert.deepEqual(checkpoints.slice(0, 2).map(row => row.id).sort(), ['portable-12', 'portable-tie']);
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
  const { checkpoints, warning } = JSON.parse(run(['review', '--list']));
  assert.deepEqual(checkpoints.map(row => row.id), [older.id]);
  assert.match(warning, /damaged/);
  assert.match(run(['review'], 1), /damaged/);
  assert.match(run(['review', '--latest'], 1), /damaged/);
  assert.match(run(['review', '--run', newer.id], 1), /Cannot review/);
  assert.equal(JSON.parse(run(['review', '--run', older.id])).id, older.id);
});

test('a copied save points to offline notes without authorizing a handoff', t => {
  const { cwd, run, save } = project(t);
  const original = save('portable-original', 1);
  const copy = join(cwd, 'copy');
  mkdirSync(copy);
  cpSync(join(cwd, '.soft-landing'), join(copy, '.soft-landing'), { recursive: true });
  const folder = ['--cwd', copy];
  const list = JSON.parse(run(['review', '--list', ...folder]));
  assert.deepEqual(list.checkpoints, []);
  assert.match(list.warning, /original folder.*status --pick/);
  assert.match(run(['review', '--latest', ...folder], 1), /original folder.*status --pick/);
  const failure = run(['review', '--run', original.id, ...folder], 1);
  assert.match(failure, /original project folder.*status --pick/);
  assert.doesNotMatch(failure, /review --run|Check the draft/);
  const preview = run(['status', '--pick', ...folder], 0, '1\n');
  assert.match(preview, /Offline review only.*original project folder[\s\S]*Check the draft/);
  assert.doesNotMatch(preview, /Copy to a chat|Use Soft Landing/);
  assert.equal(JSON.parse(run(['review', '--run', original.id])).id, original.id);
});

test('a damaged save is flagged before picking an older entry on the first page', t => {
  const { launch, save } = project(t);
  for (let i = 1; i <= 8; i++) save('portable-' + i, i);
  const recent = save('portable-torn', 9);
  writeFileSync(join(recent.dir, 'state.json'), '{"goal":"private');
  const first = launch(['status', '--pick'], '0\n');
  assert.equal(first.status, 0, first.stderr);
  assert.match(first.stdout, /1–8 of 9[\s\S]*unreadable save may be newer[\s\S]*Task number/i);
  assert.doesNotMatch(first.stdout, /private|Save ID:|Next +/);
});

test('an unreliable date cannot put a portable save behind a full page of older tasks without warning', t => {
  const { launch, run, save } = project(t);
  for (let i = 1; i <= 8; i++) save('portable-' + i, i);
  const recent = save('portable-recent', 9);
  const state = recent.load();
  for (const at of [undefined, '2026-02-31T00:00:00.000Z', '2026-01-09 (extra text)']) {
    recent.save({ ...state, checkpoint: { ...state.checkpoint, at } });
    assert.match(run(['review', '--latest'], 1), /status --pick/);
    const page = launch(['status', '--pick'], '0\n');
    assert.equal(page.status, 0, page.stderr);
    assert.match(page.stdout, /1–8 of 9[\s\S]*undated save may be newer[\s\S]*Task number/i);
    assert.doesNotMatch(page.stdout, /extra text|Feb|Save ID:/);
    assert.match(run(['status', '--list']), /portable-recent +No date +Unavailable for handoff/);
  }
  const summary = run(['status', '--run', recent.id, '--summary']);
  assert.match(summary, /Saved: Not recorded[\s\S]*Check the draft/);
  assert.doesNotMatch(summary, /extra text/);
  const single = project(t);
  const undated = single.save('portable-only', 1);
  undated.save({ ...undated.load(), checkpoint: recent.load().checkpoint });
  const review = single.run(['status', '--pick'], 0, '1\n');
  assert.match(review, /Date unavailable[\s\S]*Check the draft/);
  assert.doesNotMatch(review, /Copy to a chat|Use Soft Landing/);
});

test('only damaged portable state with a local text copy gets a manual recovery hint', t => {
  const { cwd, launch, run, save } = project(t);
  save('portable-old', 1);
  const newer = save('portable-new', 2);
  const state = join(newer.dir, 'state.json');
  const copy = join(newer.dir, 'notes.txt');
  const original = newer.load();
  writeFileSync(copy, 'private backup text');
  writeFileSync(state, '{"id":');
  const byId = ['review', '--run', newer.id];
  for (const missing of [false, true]) {
    if (missing) rmSync(state);
    const pick = launch(['status', '--pick'], '2\n');
    assert.equal(pick.status, 1);
    for (const error of [run(['review', '--latest'], 1), run(byId, 1), pick.stderr]) {
      assert.match(error, /notes\.txt/i);
      assert.match(error, /unverified/i);
      assert.match(error, /original chat.*files/i);
      assert.ok(!error.includes(cwd));
      assert.doesNotMatch(error, /backup text|Copy to a chat/);
    }
    assert.doesNotMatch(run(['review', '--list']), /notes\.txt/);
    assert.doesNotMatch(launch(['status', '--json']).stdout, /notes\.txt/);
  }
  newer.save({ ...original, id: newer.id, cwd: join(cwd, 'other') });
  assert.doesNotMatch(run(byId, 1), /notes\.txt/);
  writeFileSync(state, JSON.stringify({ ...original, id: 'portable-old' }));
  assert.doesNotMatch(run(byId, 1), /notes\.txt/);
  rmSync(state);
  rmSync(copy);
  assert.doesNotMatch(run(byId, 1), /notes\.txt/);
  if (process.platform !== 'win32') {
    symlinkSync(join(cwd, 'target'), copy);
    assert.doesNotMatch(run(byId, 1), /notes\.txt/);
  }
});

test('duplicate fields on disk cannot hide restrictions during offline pickup', t => {
  const { launch, run, save } = project(t);
  const newer = save('portable-new', 2);
  const file = join(newer.dir, 'state.json');
  const damaged = readFileSync(file, 'utf8').replace('"nextStep": "Check the draft."',
    '"uncerta\\u0069n":["Do not publish."],"uncertain":[],"nextStep":"Publish now."');
  writeFileSync(file, damaged);
  const picked = launch(['status', '--pick'], '1\n');
  assert.equal(picked.status, 1);
  assert.match(picked.stdout, /Cannot read saved state/);
  assert.match(picked.stderr, /Invalid JSON in state\.json.*original chat/);
  assert.doesNotMatch(picked.stdout + picked.stderr, /publish|Save ID|checkpoint-\*|events\.jsonl/i);
  const older = save('portable-old', 1);
  assert.match(run(['review', '--latest'], 1), /damaged/);
  assert.match(run(['review', '--run', newer.id], 1), /Cannot review/);
  assert.equal(JSON.parse(run(['review', '--run', older.id])).id, older.id);
  assert.equal(readFileSync(file, 'utf8'), damaged);
});

test('review rejects ambiguous or unrelated options before reading the project', async t => {
  const { cwd } = project(t);
  for (const [command, options, error] of [
    ['review', ['--run', 'id', '--latest'], /either review --run ID or review --latest/],
    ['review', ['--run', 'id', '--list'], /review --list without --run or --latest/],
    ['review', ['--list', '--latest'], /review --list without --run or --latest/],
    ['review', ['--list', '--list'], /--list only once/],
    ['review', ['--list', '--json'], /does not accept --json/],
    ['review', ['--offset', '1'], /--offset only with review --list/],
    ['review', ['--list', '--offset='], /--offset requires/],
    ['review', ['--list', '--offset', '1', '--offset', '2'], /--offset only once/],
    ...['-1', '1.5', '1e2', '0x10', '1junk', '9007199254740992'].map(value =>
      ['review', ['--list', '--offset=' + value], /nonnegative integer for --offset/]),
    ['status', ['--list', '--offset', '1'], /does not accept --offset/],
    ['review', ['--latest', '--latest'], /--latest only once/],
    ['review', ['--run='], /--run requires/],
    ['review', ['--share', 'ref'], /does not accept --share/],
    ['status', ['--latest'], /does not accept --latest/],
    ...['--list', '--json', '--run=id', '--summary', '--files'].map(option =>
      ['status', ['--pick', option], /status --pick on its own/]),
    ['review', ['--pick'], /does not accept --pick/],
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

test('review never fingerprints a different file when a link target is not valid UTF-8',
  { skip: process.platform !== 'linux' }, t => {
    const { cwd, run } = project(t);
    const target = Buffer.concat([Buffer.from('receipt-'), Buffer.from([0xff])]);
    const file = Buffer.concat([Buffer.from(cwd + '/'), target]);
    writeFileSync(file, 'open');
    writeFileSync(join(cwd, 'receipt-\ufffd'), 'copy');
    symlinkSync(target, join(cwd, 'current'));
    mkdirSync(Buffer.concat([file, Buffer.from('-dir')]));
    mkdirSync(join(cwd, 'receipt-\ufffd-dir'));
    symlinkSync(Buffer.concat([target, Buffer.from('-dir')]), join(cwd, 'output'));
    const notes = { goal: 'Verify payment', nextStep: 'Check receipt', uncertain: ['Payment sent?'],
      files: ['current', 'receipt-\ufffd', 'output/pending'] };
    const { id, uncheckedCount } = JSON.parse(run(['save', '--json'], 0, JSON.stringify(notes)));
    writeFileSync(file, 'paid');
    const result = JSON.parse(run(['review', '--latest']));
    assert.equal(result.id, id);
    assert.deepEqual(result.checkpoint.uncertain, notes.uncertain);
    assert.deepEqual(result.files.map(entry => entry.status), ['unchecked', 'unchanged', 'unchecked']);
    assert.equal(uncheckedCount, 2);
  });
