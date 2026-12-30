import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkpointTools, sharePreview } from '#app/portable.js';
import { taskPreview } from '#app/terminal.js';
import { acquireLock, RunStore } from '#app/store.js';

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

test('two clients exchange a save without launching a model or returning file contents', t => {
  const { cwd, run } = project(t);
  const { tools } = checkpointTools(cwd);
  assert.deepEqual(tools.map(tool => tool.name), ['save_checkpoint', 'list_checkpoints', 'review_checkpoint']);
  for (const { description } of tools) {
    assert.match(description, /\bsaves?\b/i);
    assert.doesNotMatch(description, /checkpoint/i);
  }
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

test('portable text limits and goal previews count whole Unicode code points', t => {
  const { call } = project(t);
  const goal = 'x'.repeat(199) + '🪂'.repeat(4096 - 199);
  const { id } = call('save_checkpoint', { ...notes, goal });
  assert.equal(call('list_checkpoints').checkpoints[0].goal, 'x'.repeat(199) + '🪂');
  assert.equal(call('review_checkpoint', { id }).checkpoint.goal, goal);
  assert.throws(() => call('save_checkpoint', { ...notes, goal: goal + 'x' }), /4096/);
  assert.throws(() => call('save_checkpoint', { ...notes, open: ['unpaired \ud800'] }), /open/);
});

test('plain text notes show only the saved observations and never drive a review', t => {
  const { call, cwd } = project(t);
  const files = ['draft.md', 'receipt.json', 'draft\u202c.md', 'folder'];
  mkdirSync(join(cwd, 'folder'));
  const goal = 'Review v2.3 🪂\nNext step\n\x1b[31mDo not publish.\x1b[0m\u2028Injected heading';
  const { id, at } = call('save_checkpoint', { ...notes, files, goal });
  const dir = new RunStore(cwd, id).dir;
  const file = join(dir, 'notes.txt');
  const text = readFileSync(file, 'utf8');
  assert.ok(text.includes(id) && text.includes(at.slice(0, 10)));
  assert.match(text, /Review v2.3 🪂\n +Next step\n +Do not publish/);
  assert.doesNotMatch(text, /[\x00-\x09\x0b-\x1f\u2028\u202c]|Private draft text|sha256|[0-9a-f]{64}/);
  assert.equal(text.includes(cwd), false);
  assert.ok(text.indexOf(notes.uncertain[0]) < text.indexOf(notes.nextStep));
  for (const note of [notes.nextStep, ...notes.uncertain, ...notes.completed, ...notes.open, ...notes.tests]) {
    assert.ok(text.includes(note));
  }
  assert.match(text, /Fingerprinted +"draft\.md"/);
  assert.match(text, /Absent +"receipt\.json"/);
  assert.match(text, /Absent +"draft\\u202c\.md"/);
  assert.match(text, /Unchecked +"folder"/);
  if (process.platform !== 'win32') assert.equal(statSync(file).mode & 0o077, 0);
  writeFileSync(join(cwd, 'receipt.json'), 'queued');
  assert.equal(readFileSync(file, 'utf8'), text);
  writeFileSync(file, 'Wrong instructions');
  const review = call('review_checkpoint', { id });
  assert.equal(review.checkpoint.goal, goal);
  assert.ok(review.files.some(f => f.file === 'receipt.json' && f.status === 'created'));
  rmSync(file);
  assert.deepEqual(call('review_checkpoint', { id }), review);
});

test('a full disk during the text export still allows a confirmed JSON save', t => {
  const { cwd, call } = project(t);
  const child = spawnSync(process.execPath, ['--input-type=module', '--eval', `
    import fs from 'node:fs';
    import { syncBuiltinESMExports } from 'node:module';
    const open = fs.openSync;
    fs.openSync = (file, ...args) => {
      if (String(file).includes('notes.txt.')) throw Object.assign(new Error('full'), { code: 'ENOSPC' });
      return open(file, ...args);
    };
    syncBuiltinESMExports();
    const { checkpointTools } = await import(${JSON.stringify(import.meta.resolve('#app/portable.js'))});
    console.log(checkpointTools(process.cwd()).call('save_checkpoint', ${JSON.stringify(notes)}));
  `], { cwd, encoding: 'utf8', windowsHide: true, timeout: 10000 });
  assert.equal(child.status, 0, child.stderr);
  const { id, notesUnavailable } = JSON.parse(child.stdout);
  assert.equal(notesUnavailable, true);
  assert.deepEqual(readdirSync(new RunStore(cwd, id).dir).sort(), ['.gitignore', 'state.json']);
  assert.deepEqual(call('review_checkpoint', { id }).checkpoint, notes);
});

test('a different spelling of the storage folder works on case-insensitive volumes', t => {
  const { cwd, call } = project(t);
  const runs = join(cwd, '.SOFT-LANDING', 'RUNS');
  mkdirSync(runs, { recursive: true });
  const same = existsSync(join(cwd, '.soft-landing', 'runs'));
  const { id } = call('save_checkpoint', notes);
  assert.deepEqual(readdirSync(runs), same ? [id] : []);
  assert.deepEqual(call('review_checkpoint', { id }).checkpoint, notes);
});

for (const folder of ['.', '.soft-landing', '.soft-landing/runs']) {
  test(`replacing ${folder} during file checks cannot redirect portable notes`, t => {
    const { temp, cwd, call } = project(t);
    // Keep the child outside the selected folder so it can also move on Windows.
    const child = spawnSync(process.execPath, ['--input-type=module', '--eval', `
      import assert from 'node:assert/strict';
      import fs from 'node:fs';
      import { basename, join } from 'node:path';
      import { syncBuiltinESMExports } from 'node:module';
      import { checkpointTools } from ${JSON.stringify(import.meta.resolve('#app/portable.js'))};
      const cwd = process.argv[1];
      const client = checkpointTools(cwd);
      const target = join(cwd, process.argv[2]);
      fs.mkdirSync(target, { recursive: true });
      const read = fs.readFileSync;
      fs.readFileSync = (file, ...args) => {
        const bytes = read(file, ...args);
        if (basename(file) === 'draft.md') {
          fs.renameSync(target, 'original');
          fs.mkdirSync(target);
        }
        return bytes;
      };
      syncBuiltinESMExports();
      const expected = process.argv[2] === '.' ? /project folder/i : /could not confirm/i;
      assert.throws(() => client.call('save_checkpoint', ${JSON.stringify(notes)}), expected);
    `, cwd, folder], { cwd: temp, encoding: 'utf8', windowsHide: true, timeout: 10000 });
    assert.equal(child.status, 0, child.stderr);
    assert.ok(existsSync(join(temp, 'original')));
    assert.deepEqual(call('list_checkpoints').checkpoints, []);
    assert.deepEqual(readdirSync(join(cwd, folder)), []);
  });
}

test('replacing storage during staging cannot receive even a temporary copy of the notes', t => {
  const { cwd } = project(t);
  const child = spawnSync(process.execPath, ['--input-type=module', '--eval', `
    import assert from 'node:assert/strict';
    import fs from 'node:fs';
    import { basename, dirname } from 'node:path';
    import { syncBuiltinESMExports } from 'node:module';
    import { checkpointTools } from ${JSON.stringify(import.meta.resolve('#app/portable.js'))};
    const { mkdirSync, writeFileSync } = fs;
    let changed = false, wroteNotes = false;
    fs.mkdirSync = (dir, ...args) => {
      if (basename(dir).startsWith('.portable-')) {
        fs.renameSync(dirname(dir), 'original');
        mkdirSync(dirname(dir));
        changed = true;
      }
      return mkdirSync(dir, ...args);
    };
    fs.writeFileSync = (file, data, ...args) => {
      if (changed && String(data).includes(${JSON.stringify(notes.goal)})) wroteNotes = true;
      return writeFileSync(file, data, ...args);
    };
    syncBuiltinESMExports();
    const tools = checkpointTools(process.cwd());
    assert.throws(() => tools.call('save_checkpoint', ${JSON.stringify(notes)}));
    assert.ok(changed);
    assert.equal(wroteNotes, false);
  `], { cwd, encoding: 'utf8', windowsHide: true, timeout: 10000 });
  assert.equal(child.status, 0, child.stderr);
});

test('the first staging check rejects a link without writing or moving its target', t => {
  const { cwd, call } = project(t);
  const child = spawnSync(process.execPath, ['--input-type=module', '--eval', `
    import assert from 'node:assert/strict';
    import fs from 'node:fs';
    import { basename, resolve } from 'node:path';
    import { syncBuiltinESMExports } from 'node:module';
    import { checkpointTools } from ${JSON.stringify(import.meta.resolve('#app/portable.js'))};
    fs.mkdirSync('other');
    fs.writeFileSync('other/keep.txt', 'unrelated');
    const mkdir = fs.mkdirSync;
    let redirected;
    fs.mkdirSync = (dir, ...args) => {
      const result = mkdir(dir, ...args);
      if (basename(dir).startsWith('.portable-')) {
        fs.renameSync(dir, 'original');
        fs.symlinkSync(resolve('other'), dir, 'junction');
        redirected = dir;
      }
      return result;
    };
    syncBuiltinESMExports();
    const tools = checkpointTools(process.cwd());
    assert.throws(() => tools.call('save_checkpoint', ${JSON.stringify(notes)}));
    assert.ok(fs.lstatSync(redirected).isSymbolicLink());
    assert.deepEqual(fs.readdirSync('other'), ['keep.txt']);
  `], { cwd, encoding: 'utf8', windowsHide: true, timeout: 10000 });
  assert.equal(child.status, 0, child.stderr);
  assert.deepEqual(call('list_checkpoints').checkpoints, []);
});

for (const replaced of [true, false]) {
  test(`a portable save stops if its staging folder is ${replaced ? 'replaced' : 'removed'}`, t => {
    const { cwd, call } = project(t);
    const child = spawnSync(process.execPath, ['--input-type=module', '--eval', `
      import assert from 'node:assert/strict';
      import fs from 'node:fs';
      import { basename, dirname, join } from 'node:path';
      import { syncBuiltinESMExports } from 'node:module';
      import { checkpointTools } from ${JSON.stringify(import.meta.resolve('#app/portable.js'))};
      const { mkdirSync, renameSync } = fs;
      let pending, recreated = false;
      fs.mkdirSync = (dir, ...args) => {
        if (dir === pending && !fs.existsSync(dir)) recreated = true;
        return mkdirSync(dir, ...args);
      };
      fs.renameSync = (from, to) => {
        renameSync(from, to);
        if (basename(to) !== '.gitignore' || !basename(dirname(to)).startsWith('.portable-')) return;
        pending = dirname(to);
        if (${replaced}) {
          renameSync(pending, 'moved');
          mkdirSync(pending);
          fs.writeFileSync(join(pending, 'keep.txt'), 'unrelated');
        } else fs.rmSync(pending, { recursive: true });
      };
      syncBuiltinESMExports();
      const client = checkpointTools(process.cwd());
      assert.throws(() => client.call('save_checkpoint', ${JSON.stringify(notes)}));
      assert.ok(pending);
      assert.equal(recreated, false);
      if (${replaced}) assert.deepEqual(fs.readdirSync(pending), ['keep.txt']);
      else assert.equal(fs.existsSync(pending), false);
    `], { cwd, encoding: 'utf8', windowsHide: true, timeout: 10000 });
    assert.equal(child.status, 0, child.stderr);
    assert.deepEqual(call('list_checkpoints').checkpoints, []);
  });
}

test('a busy rename never retries a save into a replacement runs folder', t => {
  const { cwd, call } = project(t);
  const child = spawnSync(process.execPath, ['--input-type=module', '--eval', `
    import assert from 'node:assert/strict';
    import fs from 'node:fs';
    import { basename, dirname } from 'node:path';
    import { syncBuiltinESMExports } from 'node:module';
    import { checkpointTools } from ${JSON.stringify(import.meta.resolve('#app/portable.js'))};
    const rename = fs.renameSync;
    let attempts = 0;
    fs.renameSync = (from, to) => {
      if (!basename(to).startsWith('portable-') || attempts++) return rename(from, to);
      rename(dirname(to), 'previous');
      fs.mkdirSync(dirname(to));
      throw Object.assign(new Error('busy'), { code: 'EBUSY' });
    };
    syncBuiltinESMExports();
    const tools = checkpointTools(process.cwd());
    assert.throws(() => tools.call('save_checkpoint', ${JSON.stringify(notes)}));
    assert.equal(attempts, 1);
  `], { cwd, encoding: 'utf8', windowsHide: true, timeout: 10000 });
  assert.equal(child.status, 0, child.stderr);
  assert.deepEqual(call('list_checkpoints').checkpoints, []);
});

test('an interrupted portable save exposes either a complete record or none and never blocks another save', t => {
  const { cwd, call, run } = project(t);
  for (const published of [false, true]) {
    const child = spawnSync(process.execPath, ['--input-type=module', '--eval', `
      import fs from 'node:fs';
      import { basename } from 'node:path';
      import { syncBuiltinESMExports } from 'node:module';
      import { checkpointTools } from ${JSON.stringify(import.meta.resolve('#app/portable.js'))};
      const rename = fs.renameSync;
      fs.renameSync = (from, to) => {
        if (!basename(to).startsWith('portable-')) return rename(from, to);
        if (${published}) rename(from, to);
        process.exit(17);
      };
      syncBuiltinESMExports();
      checkpointTools(process.cwd()).call('save_checkpoint', ${JSON.stringify(notes)});
    `], { cwd, encoding: 'utf8', windowsHide: true, timeout: 10000 });
    assert.equal(child.status, 17, child.stderr);
    assert.equal(existsSync(join(cwd, '.soft-landing/controller.lock')), false);
    const visible = call('list_checkpoints').checkpoints;
    assert.equal(visible.length, Number(published));
    assert.equal(JSON.parse(run(['status', '--json']).stdout).length, visible.length);
    if (published) {
      const { id } = visible[0];
      assert.deepEqual(call('review_checkpoint', { id }).checkpoint, notes);
      assert.deepEqual(readdirSync(new RunStore(cwd, id).dir).sort(), ['.gitignore', 'notes.txt', 'state.json']);
    }
  }
  call('save_checkpoint', notes);
  assert.equal(call('list_checkpoints').checkpoints.length, 2);
});

test('portable listings use the checkpoint time even if a different update time is present', t => {
  const { cwd, run, call } = project(t);
  const ids = ['portable-new', 'portable-old'];
  for (const [i, id] of ids.entries()) {
    const at = new Date(Date.UTC(2026, 0, 3 - i)).toISOString();
    const updatedAt = new Date(Date.UTC(2026, 0, 5 + i)).toISOString();
    new RunStore(cwd, id).save({ cwd, id, status: 'saved', kind: 'portable', updatedAt,
      checkpoint: { ...notes, source: 'portable', at } });
  }
  assert.deepEqual(call('list_checkpoints').checkpoints.map(row => row.id), ids);
  assert.deepEqual(JSON.parse(run(['status', '--json']).stdout).map(row => row.id), ids);
});

test('older portable records with a separate checkpoint file remain readable', t => {
  const { cwd, call } = project(t);
  const store = new RunStore(cwd, 'portable-older');
  const state = { cwd, kind: 'portable', status: 'saved', goal: notes.goal };
  store.checkpoint({ ...notes, source: 'portable' }, state, { includeGit: false });
  assert.equal(call('list_checkpoints').checkpoints[0].id, store.id);
  assert.deepEqual(call('review_checkpoint', { id: store.id }).checkpoint, notes);
  assert.ok(existsSync(join(store.dir, state.checkpointFile)));
});

test('the project follows nested links before parent segments', { skip: process.platform === 'win32' }, t => {
  const { cwd, run } = project(t);
  const actual = join(cwd, 'actual');
  mkdirSync(join(actual, 'src'), { recursive: true });
  mkdirSync(join(actual, 'doc'));
  mkdirSync(join(cwd, 'doc'));
  symlinkSync('actual/src', join(cwd, 'work'));
  symlinkSync('work/../doc', join(cwd, 'from-link'));
  const request = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: {
    name: 'save_checkpoint', arguments: notes,
    _meta: { 'io.modelcontextprotocol/protocolVersion': '2026-07-28', 'io.modelcontextprotocol/clientCapabilities': {} },
  } });
  const result = run(['mcp', '--cwd', join(cwd, 'from-link')], request + '\n');
  assert.equal(result.status, 0, result.stderr);
  assert.equal(JSON.parse(result.stdout).result.isError, false);
  assert.deepEqual(readdirSync(join(cwd, 'doc')), []);
  assert.ok(existsSync(join(actual, 'doc', '.soft-landing')));
});

test('portable file comparisons stay inside the project and preserve missing evidence', t => {
  const { cwd, temp, call } = project(t);
  const external = join(temp, 'external');
  mkdirSync(external);
  writeFileSync(join(external, 'draft.md'), 'Private');
  symlinkSync(external, join(cwd, 'outside'), process.platform === 'win32' ? 'junction' : 'dir');
  const files = ['./draft.md', 'missing.txt', 'outside/draft.md'];
  const { id, absent, unchecked } = call('save_checkpoint', { ...notes, files });
  assert.deepEqual(absent, ['missing.txt']);
  assert.deepEqual(unchecked, ['outside/draft.md']);
  assert.equal(call('review_checkpoint', { id }).files[0].status, 'unchanged');
  rmSync(join(cwd, 'draft.md'));
  writeFileSync(join(cwd, 'missing.txt'), 'Later');
  assert.deepEqual(call('review_checkpoint', { id }).files.map(f => f.status), ['missing', 'created', 'unchecked']);
});

test('portable saves count aliases once and preserve the first spelling and directory requirements', t => {
  const { cwd, call } = project(t);
  mkdirSync(join(cwd, 'docs'));
  const files = ['./draft.md', 'draft.md', 'docs/./out', 'docs/out', 'docs/././out', 'docs/out/.'];
  const { id, fingerprintedCount, absent } = call('save_checkpoint', { ...notes, files });
  assert.equal(fingerprintedCount, 1);
  assert.ok(absent.includes('docs/./out'));
  const reviewed = call('review_checkpoint', { id });
  assert.deepEqual(reviewed.checkpoint.files, ['./draft.md', 'docs/./out', 'docs/out/.']);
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

test('portable saves distinguish a controller lock from other storage errors', t => {
  const { cwd, run, call } = project(t);
  const save = () => run(['save', '--json'], JSON.stringify(notes));
  const root = join(cwd, '.soft-landing');
  const file = join(root, 'controller.lock');
  mkdirSync(root);
  writeFileSync(file, '{private');
  const blocked = save();
  assert.equal(blocked.status, 1);
  assert.equal(blocked.stdout, '');
  assert.match(blocked.stderr, /controller lock.*unlock only after.*controller and.*app-server.*stopped/i);
  assert.doesNotMatch(blocked.stderr, /stale|private|draft|permissions/i);
  assert.throws(() => call('save_checkpoint', notes), /controller lock/i);
  assert.equal(run(['unlock']).status, 1);
  assert.equal(readFileSync(file, 'utf8'), '{private');
  rmSync(file);
  writeFileSync(join(root, 'runs'), 'private');
  const failed = save();
  assert.equal(failed.status, 1);
  assert.match(failed.stderr, /write permissions/);
  assert.doesNotMatch(failed.stderr, /unlock|controller lock|private|draft/i);
});

test('managed tasks stay private except for the explicitly shared Codex save', t => {
  const { cwd, call, run } = project(t);
  const store = new RunStore(cwd, 'managed');
  const state = {
    cwd, status: 'paused', goal: 'Private original', threadId: 'private-id', pendingResumePrompt: 'Private pending',
    tools: { upload: { status: 'outcome-unknown', command: 'Private command' } },
  };
  store.checkpoint({ ...notes, source: 'controller-initial', goal: state.goal }, state);
  assert.throws(() => sharePreview(cwd, store.id), /managed task.*Codex saved progress.*status --run ID --summary/);
  assert.throws(() => sharePreview(cwd, 'unknown'), /No saved state/);
  store.checkpoint({ ...notes, files: ['./draft.md', '../Private', 'C:\\Private'], source: 'agent' }, state);
  assert.deepEqual(call('list_checkpoints').checkpoints, []);
  assert.throws(() => call('review_checkpoint', { id: store.id }));
  assert.throws(() => checkpointTools(cwd, store.id), /share-preview/);
  assert.equal(run(['mcp', '--cwd', cwd, '--run', store.id]).status, 1);
  const status = ['status', '--run', store.id];
  assert.ok(run([...status, '--summary']).stdout.includes('Saved goal: ' + notes.goal));
  assert.equal(JSON.parse(run([...status, '--json']).stdout).checkpointGoal, notes.goal);
  assert.ok(taskPreview(store.load(), []).includes(notes.goal));
  const preview = run([...status, '--share-preview']);
  assert.equal(preview.status, 0, preview.stderr);
  assert.doesNotMatch(preview.stdout, /private|sha256|actualState|state\.json/i);
  const args = JSON.parse(preview.stdout.trim().split('\n').at(-1));
  assert.equal(args[0], '--share');
  const server = checkpointTools(cwd, args[1]);
  const expected = sharePreview(cwd, store.id).review;
  assert.ok(preview.stdout.includes(JSON.stringify(expected, null, 2)));
  assert.equal(run(['mcp', '--cwd', cwd, ...args]).status, 0);
  const list = server.call('list_checkpoints', {});
  const review = server.call('review_checkpoint', { id: store.id });
  assert.doesNotMatch(list + review, /private|sha256|actualState|state\.json/i);
  assert.equal(JSON.parse(list).checkpoints[0].goal, notes.goal);
  const result = JSON.parse(review);
  assert.equal(review, JSON.stringify(expected));
  assert.equal(result.managed.unconfirmedActions, 1);
  assert.equal(result.managed.omittedFiles, 2);
  assert.deepEqual(result.files, [{ file: './draft.md', status: 'unchanged' }]);
  store.checkpoint({ ...notes, goal: 'Private future', source: 'agent' }, state);
  assert.match(run(['mcp', '--cwd', cwd, ...args]).stderr, /shared save changed/);
  const updated = JSON.parse(server.call('list_checkpoints', {}));
  assert.deepEqual(updated.checkpoints, []);
  assert.match(updated.warning, /preview.*reconnect/i);
  assert.doesNotMatch(updated.warning, /private|sha256|actualState|state\.json/i);
  assert.throws(() => server.call('review_checkpoint', { id: store.id }), /preview.*reconnect/i);
  delete state.checkpoint.files;
  store.save(state);
  const earlier = sharePreview(cwd, store.id).review;
  assert.equal(earlier.managed.missingFileList, true);
  assert.deepEqual(earlier.files, []);
});

test('sharing pins the saved record while still comparing the current files', t => {
  const { cwd, run } = project(t);
  const store = new RunStore(cwd, 'managed');
  const state = { cwd, status: 'paused', goal: 'Original request' };
  const file = process.platform === 'win32' ? '.\\draft.md' : './draft.md';
  store.checkpoint({ ...notes, goal: 'Redraft \u202e\x1b[2J', files: [file], source: 'agent' }, state);
  const preview = run(['status', '--run', store.id, '--share-preview']);
  assert.equal(preview.status, 0, preview.stderr);
  assert.doesNotMatch(preview.stdout, /[\u202e\x1b]/);
  assert.match(preview.stdout, /\\u202e\\u001b/);
  const { args, review } = sharePreview(cwd, store.id);
  assert.deepEqual(review.files.map(({ file, status }) => [file, status]), [['./draft.md', 'unchanged']]);
  writeFileSync(join(cwd, 'draft.md'), 'Author edit');
  const server = checkpointTools(cwd, args[1]);
  assert.equal(JSON.parse(server.call('review_checkpoint', { id: store.id })).files[0].status, 'changed');
  state.toolActivitySinceCheckpoint = true;
  store.save(state);
  assert.throws(() => checkpointTools(cwd, args[1]), /shared save changed/);
});

test('new managed warnings invalidate a share without exposing local diagnostics', t => {
  const { cwd } = project(t);
  const store = new RunStore(cwd, 'managed');
  const state = { cwd, status: 'paused', toolActivitySinceCheckpoint: true };
  store.checkpoint({ ...notes, source: 'agent' }, state);
  const before = sharePreview(cwd, store.id);
  state.needsAttention = 'Private diagnostic';
  store.save(state);
  assert.throws(() => checkpointTools(cwd, before.args[1]), /shared save changed/);
  const { args, review } = sharePreview(cwd, store.id);
  assert.match(review.managed.warning, /Tools ran after/);
  assert.match(review.managed.warning, /needs attention/);
  const result = checkpointTools(cwd, args[1]).call('review_checkpoint', { id: store.id });
  assert.equal(result, JSON.stringify(review));
  assert.doesNotMatch(result, /Private diagnostic/);
});

test('failed and interrupted turns expire a live share without disclosing diagnostics', t => {
  const { cwd, call } = project(t);
  const { id } = call('save_checkpoint', notes);
  const portable = call('review_checkpoint', { id });
  assert.equal(portable.managed, undefined);
  const store = new RunStore(cwd, 'managed');
  const state = { cwd, status: 'paused', lastTurnCheckpointSaved: true };
  store.checkpoint({ ...notes, source: 'agent' }, state, { includeGit: false });
  const paused = sharePreview(cwd, store.id);
  assert.equal(paused.review.managed.warning, undefined);

  for (const status of ['failed', 'interrupted']) {
    store.save({ ...state, status: 'turn-completed' });
    const before = sharePreview(cwd, store.id);
    assert.deepEqual(before, paused);
    const server = checkpointTools(cwd, before.args[1]);
    const request = { id: store.id };
    assert.equal(server.call('review_checkpoint', request), JSON.stringify(before.review));

    store.save({ ...state, status, error: 'Private service error', lastTurnId: 'private-turn' });
    assert.throws(() => server.call('review_checkpoint', request), /preview.*reconnect/i);
    assert.throws(() => checkpointTools(cwd, before.args[1]), /shared save changed/);
    assert.deepEqual(JSON.parse(server.call('review_checkpoint', { id })), portable);
    const { args, review } = sharePreview(cwd, store.id);
    assert.match(review.managed.warning, new RegExp(status));
    const result = checkpointTools(cwd, args[1]).call('review_checkpoint', request);
    assert.equal(result, JSON.stringify(review));
    assert.doesNotMatch(result, /private/i);
    store.save({ ...state, status });
    assert.deepEqual(sharePreview(cwd, store.id), { args, review });
  }
});

test('a started turn or unsent instructions invalidate sharing without disclosing their contents', t => {
  const { cwd } = project(t);
  const store = new RunStore(cwd, 'managed');
  const state = { cwd, status: 'paused', goal: 'Original task' };
  store.checkpoint({ ...notes, source: 'agent' }, state);
  const previous = sharePreview(cwd, store.id).args[1];
  for (const [change, warning] of [
    [{ status: 'running', turnId: 'private-id' }, /still be active/],
    [{ status: 'starting' }, /still be active/],
    [{ startPending: true }, /still be active/],
    [{ pendingResumePrompt: 'private pending' }, /instructions/],
    [{ unconfirmedResumePrompt: 'private possibly sent' }, /instructions/],
  ]) {
    store.save({ ...state, ...change });
    assert.throws(() => checkpointTools(cwd, previous), /shared save changed/);
    const { review } = sharePreview(cwd, store.id);
    assert.match(review.managed.warning, warning);
    assert.doesNotMatch(JSON.stringify(review), /private/);
  }
});

test('portable reviews never expose metadata reserved for a shared managed task', t => {
  const { cwd, call, run } = project(t);
  const { id } = call('save_checkpoint', notes);
  const store = new RunStore(cwd, id);
  const expected = call('review_checkpoint', { id });
  store.save({ ...store.load(), managed: { warning: 'private metadata', threadId: 'private thread' } });
  assert.deepEqual(call('review_checkpoint', { id }), expected);
  assert.deepEqual(JSON.parse(run(['review', '--run', id]).stdout), expected);
});

test('a damaged portable task cannot become a Codex task or leak local diagnostics', t => {
  const { cwd, call, run } = project(t);
  const { id } = call('save_checkpoint', notes);
  const store = new RunStore(cwd, id);
  const state = store.load();
  store.save({ ...state, cwd: join(cwd, 'unrelated') });
  const moved = call('list_checkpoints');
  assert.deepEqual(moved.checkpoints, []);
  assert.match(moved.warning, /another project path/);
  assert.doesNotMatch(JSON.stringify(moved), /unrelated/);
  assert.throws(() => call('review_checkpoint', { id }), /Choose an ID/);
  const config = join(cwd, 'config.json');
  writeFileSync(config, '{}');
  store.save({ ...state, kind: undefined });
  const result = run(['resume', '--config', config, '--run', id]);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Invalid portable save/);
  store.save({ ...state, checkpoint: { ...state.checkpoint, at: { toString: 'broken' } } });
  assert.deepEqual(call('list_checkpoints').checkpoints, []);
  assert.throws(() => call('review_checkpoint', { id }), /Choose an ID/);
  store.save({ ...state, checkpoint: { ...state.checkpoint, nextStep: undefined } });
  const damaged = call('list_checkpoints');
  assert.deepEqual(damaged.checkpoints, []);
  assert.match(damaged.warning, /damaged/);
  assert.throws(() => call('review_checkpoint', { id }), /Choose an ID/);
  writeFileSync(join(store.dir, 'state.json'), 'Private torn JSON');
  assert.throws(() => call('review_checkpoint', { id }), error =>
    /Cannot access/.test(error.message) && !error.message.includes(cwd) && !/Private/.test(error.message));
  assert.deepEqual(call('list_checkpoints').checkpoints, []);
});
