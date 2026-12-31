import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { RunStore } from '#app/store.js';
import { checkpointTools } from '#app/portable.js';
import { listRuns } from '#app/runs.js';
import { readEvent } from '../skills/codex/event.mjs';

// Package verification runs this suite with the installed runtime and menu.
const menu = process.argv[2] === '--installed-app'
  ? realpathSync(join(process.argv[3], 'src', 'menu.js'))
  : fileURLToPath(import.meta.resolve('#app/menu.js'));
const resumePrompt = 'Resume this task? (y/N, q = quota): ';
const notePrompt = 'Note for Codex (one line): ';

async function selectRun(t, prepare, canResume, answer = 'n', drive = offlineMenu) {
  const root = mkdtempSync(join(tmpdir(), 'soft-landing-menu-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const cwd = join(realpathSync.native(root), "Editor's $ draft");
  mkdirSync(cwd);
  prepare(cwd);
  const contents = () => readdirSync(cwd, { recursive: true, withFileTypes: true }).map(entry => {
    const path = join(entry.parentPath, entry.name);
    return [path, entry.isFile() ? readFileSync(path) : null];
  }).sort(([a], [b]) => a.localeCompare(b));
  const before = contents();
  const steps = [
    ['Choose: ', '4'],
    ['Project folder (paste its full path): ', cwd],
    ['Task number (0 = back): ', '1'],
    ...(canResume ? [[resumePrompt, answer]] : []),
    ...(answer === 'q' ? [[resumePrompt, '']] : []),
  ];
  const result = await drive(root, cwd, steps);
  assert.deepEqual(contents(), before, 'Viewing a run must leave the workspace and saved state unchanged');
  return result;
}

async function offlineMenu(root, cwd, steps, { columns, rows, env: overrides, entry, args, expectedCode } = {}) {
  const guard = join(root, 'guard.cjs');
  writeFileSync(guard, `
    process.stdout.columns = ${columns};
    if (${rows}) Object.assign(process.stdout, { rows: ${rows}, isTTY: true });
    const fs = require('node:fs');
    const child = require('node:child_process');
    child.spawn = child.spawnSync = () => {
      fs.writeFileSync('unexpected-spawn', 'launch attempted');
      throw new Error('Checkpoint previews must run offline');
    };
    require('node:module').syncBuiltinESMExports();
  `);
  const env = {
    CODEX_BIN: join(root, 'no-codex.exe'), CODEX_HOME: root, HOME: root, USERPROFILE: root,
    TMPDIR: root, TEMP: root, TMP: root, SystemRoot: process.env.SystemRoot || '',
    ...overrides,
  };
  return driveMenu({ cwd, env, guard, steps, entry, args, expectedCode });
}

async function driveMenu({ cwd, env, guard, steps, entry = menu, args = [], expectedCode = 0 }) {
  steps = [...steps];
  if (!args.length && steps.at(-1)?.[1] !== null) steps.push(['Choose: ', '0']);
  const launch = guard ? ['--require', guard, entry] : [entry];
  const child = spawn(process.execPath, [...launch, ...args], { cwd, env, timeout: 10000, windowsHide: true });
  let stdout = '', stderr = '', offset = 0;
  child.stdout.setEncoding('utf8').on('data', chunk => {
    stdout += chunk;
    const [prompt, answer, beforeAnswer] = steps[0] || [];
    if (!prompt) return;
    const position = stdout.indexOf(prompt, offset);
    if (position === -1) return;
    offset = position + prompt.length;
    steps.shift();
    beforeAnswer?.();
    if (answer === null) child.stdin.end();
    else child.stdin.write(Buffer.isBuffer(answer) ? answer : answer + '\n');
  });
  child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk; });
  const [code, signal] = await once(child, 'close');
  assert.equal(code, expectedCode, `${signal || stderr}\n${stdout}`);
  assert.deepEqual(steps, []);
  return { stdout, stderr };
}

test('Desktop start and review explain how to correct a missing project folder', async t => {
  const root = mkdtempSync(join(tmpdir(), 'soft landing folder '));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const missing = join(root, 'Wrong name');
  const { stdout, stderr } = await offlineMenu(root, root, ['3', '4'].flatMap(choice => [
    ['Choose: ', choice],
    ['Project folder (paste its full path): ', missing],
  ]));
  assert.equal(stderr.match(/Project folder not found\. Check the full path/g)?.length, 2);
  assert.doesNotMatch(stderr, /ENOENT|realpath/);
  assert.doesNotMatch(stdout, /What should Codex do|No tasks in this project/);
  assert.equal(existsSync(missing), false);
});

test('Desktop menu previews a paused example offline without opening a project or offering resume', async t => {
  const root = mkdtempSync(join(tmpdir(), 'soft landing example '));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const cwd = join(root, 'project');
  mkdirSync(cwd);
  writeFileSync(join(cwd, 'draft.md'), 'private draft');
  const { stdout, stderr } = await offlineMenu(root, cwd, [
    ['Choose: ', '6'],
    ['Offline demo · r receipt / Enter back', 'r'],
    ['Offline example · Enter to return', ''],
  ], { columns: 40, rows: 16 });

  assert.equal(stderr, '');
  assert.match(stdout, /6  View a paused example \(offline\)/);
  assert.match(stdout, /Demo 5h quota left: warn 15%, pause 5%/);
  const [first, example] = stdout.split('Choose: ');
  assert.match(first, /With the skill in your current chat\n    Use Soft Landing\.\n    Save my place at each milestone\./);
  assert.doesNotMatch(first, /INSTALL\./);
  assert.match(first, /3  Start a separate Codex task\n  4  Review saves or resume Codex tasks/);
  assert.match(first, /7  Set up MCP \(Claude Code, OpenCode\)/);
  assert.match(first, /Try 6 offline\. No sign-in needed/);
  const end = 'Enter to return: ';
  const demo = example.slice(0, example.indexOf(end) + end.length);
  for (const screen of [first + 'Choose: ', ...demo.split(/\n(?=Simulated receipt)/)]) {
    assert.ok(screen.trimStart().split('\n').length <= 16, screen);
    for (const line of screen.split('\n')) assert.ok(line.length < 40, line);
  }
  assert.match(stdout, /Portable +Draft release notes\./);
  assert.match(stdout, /Saved notes\nDone +Saved draft and outline\./);
  assert.match(stdout, /Saved step +Request a review\./);
  assert.match(stdout, /Files now\nChanged +draft.md\nMissing +outline.md\nCreated +receipt.json/);
  assert.match(stdout, /Uncertain +Review request\nSaved step/);
  assert.match(stdout, /Next +Verify before retrying\./);
  assert.match(stdout, /Simulated receipt #42 · Review queued\.\nIt covers v2\.3\. The draft is now v2\.4\./);
  assert.match(stdout, /check the receipt\nand tell your agent what you found\./);
  assert.doesNotMatch(stdout, /Project folder|Resume this task|private draft/);
  assert.equal(readFileSync(join(cwd, 'draft.md'), 'utf8'), 'private draft');
  assert.deepEqual(readdirSync(cwd), ['draft.md']);
  assert.deepEqual(readdirSync(root).sort(), ['guard.cjs', 'project']);
});

test('Enter leaves the offline example without opening the simulated receipt', async t => {
  const cwd = mkdtempSync(join(tmpdir(), 'soft landing demo '));
  t.after(() => rmSync(cwd, { force: true, recursive: true }));
  const { stdout, stderr } = await offlineMenu(cwd, cwd, [
    ['Choose: ', '6'], ['r receipt / Enter back', ''], ['Choose: ', '7'], ['Agent (', ''],
  ]);
  assert.equal(stderr, '');
  assert.doesNotMatch(stdout, /Simulated receipt/);
  assert.match(stdout, /Portable saves only.*use 4 and press s/);
});

test('Desktop menu displays the checkpoint summary and file preview before asking to resume', async t => {
  const { stdout, stderr } = await selectRun(t, cwd => {
    const store = new RunStore(cwd, 'paused-draft');
    const state = {
      id: store.id, cwd, status: 'paused', goal: 'Review the draft', lastTurnCheckpointSaved: true,
      unconfirmedResumePrompt: 'Log the review once.',
      pendingResumePrompt: 'Preserve the title.',
      tools: { review: { type: 'commandExecution', status: 'outcome-unknown', command: 'record review receipt' } },
    };
    writeFileSync(join(cwd, 'draft.md'), 'original draft');
    writeFileSync(join(cwd, 'outline.md'), 'outline');
    mkdirSync(join(cwd, 'attachments'));
    store.checkpoint({
      source: 'agent',
      completed: ['Saved the draft'],
      files: ['draft.md', 'outline.md', 'attachments'],
      tests: ['Heading check passed'],
      nextStep: 'Check the review receipt before repeating the action.',
    }, state);
    writeFileSync(join(cwd, 'draft.md'), 'edited draft');
    rmSync(join(cwd, 'outline.md'));
  }, true);

  assert.equal(stderr, '');
  const [beforeResume] = stdout.split(resumePrompt);
  let remaining = beforeResume;
  for (const expected of [
    '1  Paused | Review the draft',
    'Paused      Review the draft',
    'Unconfirmed guidance Log the review once.',
    'Pending guidance Preserve the title.',
    'Saved notes',
    'Done        Saved the draft',
    'Tests       Heading check passed',
    'Saved step  Check the review receipt before repeating the action.',
    'Files now',
    'Changed     draft.md',
    'Missing     outline.md',
    'Unchecked   attachments (no saved fingerprint)',
    'Unconfirmed record review receipt',
    'Next        Verify before retrying.',
  ]) {
    const index = remaining.indexOf(expected);
    assert.ok(index >= 0, `Missing or out of order: ${expected}\n${beforeResume}`);
    remaining = remaining.slice(index + expected.length);
  }
  assert.doesNotMatch(beforeResume, /"id": "paused-draft"/);
});

test('Desktop menu pages through similar tasks by activity and reviews the selected number offline', async t => {
  const cwd = realpathSync.native(mkdtempSync(join(tmpdir(), 'soft landing pages ')));
  t.after(() => rmSync(cwd, { force: true, recursive: true }));
  for (let i = 1; i <= 10; i++) {
    new RunStore(cwd, 'task-' + String(i).padStart(3, '0')).save({
      cwd, goal: 'Review the draft', status: 'paused', createdAt: '2026-01-01',
      updatedAt: new Date(2026, 0, 1, 0, 0, i).toISOString(),
      checkpoint: { nextStep: 'Check receipt ' + i },
    });
  }
  const first = 'Task number (n = next, 0 = back): ';
  const last = 'Task number (p = previous, 0 = back): ';
  const { stdout, stderr } = await offlineMenu(cwd, cwd, [
    ['Choose: ', '4'], ['Project folder (paste its full path): ', cwd],
    [first, 'n'], [last, '1'], [last, 'P'], [first, 'N'], [last, '9'], [resumePrompt, ''],
  ]);
  assert.match(stderr, /number shown on this page/);
  const firstPage = stdout.split(first)[0];
  assert.match(firstPage, /1–8 of 10[\s\S]*1  Paused \| Review the draft\n.*task-010/);
  assert.doesNotMatch(firstPage, /task-002/);
  assert.match(stdout, /9–10 of 10[\s\S]*9  Paused \| Review the draft\n.*task-002/);
  assert.match(stdout, /Check receipt 2\n/);
  assert.ok(stdout.includes('Project: ' + cwd + '\nTask ID: task-002'));
  assert.doesNotMatch(stdout, /Check receipt 10\n/);
});

test('a project replaced during confirmation cannot receive the reviewed task', async t => {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'soft landing changed ')));
  t.after(() => rmSync(root, { force: true, recursive: true }));
  const cwd = join(root, 'project');
  mkdirSync(cwd);
  const { stdout, stderr } = await offlineMenu(root, root, [
    ['Choose: ', '3'], ['Project folder', cwd], [taskPrompt, 'Review this draft.\n.'], [configPrompt, ''],
    [startPrompt, 'y', () => { renameSync(cwd, join(root, 'previous')); mkdirSync(cwd); }],
  ], { env: { CODEX_BIN: process.execPath, CODEX_HOME: undefined } });
  assert.match(stderr, /project folder changed/i);
  assert.doesNotMatch(stdout, /Checking quota before starting/);
  assert.deepEqual(readdirSync(cwd), []);
  assert.equal(existsSync(join(root, 'unexpected-spawn')), false);
});

test('selecting a task reloads the record if Codex saved while the list was open', async t => {
  const cwd = realpathSync.native(mkdtempSync(join(tmpdir(), 'soft landing latest ')));
  t.after(() => rmSync(cwd, { force: true, recursive: true }));
  const store = new RunStore(cwd, 'review');
  const task = { cwd, goal: 'Request a review.', status: 'running', turnId: 'old' };
  store.save({ ...task, checkpoint: { nextStep: 'Send the request.' } });
  const { stdout, stderr } = await offlineMenu(cwd, cwd, [
    ['Choose: ', '4'], ['Project folder (paste its full path): ', cwd],
    ['Task number (0 = back): ', '1', () => store.save({ ...task, status: 'paused', turnId: null,
      checkpoint: { source: 'agent', nextStep: 'Check the receipt first.' }, lastTurnCheckpointSaved: true })],
    [resumePrompt, ''],
  ]);
  assert.equal(stderr, '');
  assert.match(stdout, /Running at last save .*Request a review\.[\s\S]*Paused +Request a review\./);
  assert.match(stdout, /Next +Check the receipt first\./);
  assert.doesNotMatch(stdout, /Send the request/);
});

test('Desktop menu explains when no checkpoint was saved', async t => {
  const { stdout, stderr } = await selectRun(t, cwd => {
    const store = new RunStore(cwd, 'no-checkpoint');
    store.save({ id: store.id, cwd, status: 'paused', lastTurnCheckpointSaved: false });
  }, true, '');
  assert.equal(stderr, '');
  const [beforeResume] = stdout.split(resumePrompt);
  assert.match(beforeResume, /No valid progress notes from the agent yet/);
  assert.match(beforeResume, /Files +File list not recorded\./);
  assert.doesNotMatch(beforeResume, /preview sharing/);
});

test('a task held before its first turn shows its own thresholds and access', async t => {
  const { stdout, stderr } = await selectRun(t, cwd => {
    const store = new RunStore(cwd, 'held');
    store.checkpoint({ source: 'controller-initial', files: [], nextStep: 'Read the draft.' }, {
      cwd, status: 'waiting-for-budget', goal: 'Review the draft',
      config: { warningRemaining: 48, handoffRemaining: 30, sandbox: 'read-only' },
      limits: { health: 'fresh', canStart: false, windows: [{ remaining: 25, severity: 'handoff', windowDurationMins: 300 }] },
    });
  }, true);
  assert.equal(stderr, '');
  const preview = stdout.split(resumePrompt)[0];
  assert.match(preview, /5-hour window: 25% remaining/);
  assert.match(preview, /Saved thresholds: warn at 48%, pause at 30%/);
  assert.match(preview, /read-only sandbox/);
  assert.doesNotMatch(preview, /Last turn save|preview sharing|can edit project files/);
});

test('status --pick shows one offline review by number, even with no working agent', async t => {
  const entry = join(menu, '..', 'cli.js');
  const prompt = 'Task number (0 = exit): ';
  let id;
  const { stdout, stderr } = await selectRun(t, cwd => {
    const { call } = checkpointTools(cwd);
    writeFileSync(join(cwd, 'draft.md'), 'First draft');
    id = JSON.parse(call('save_checkpoint', {
      goal: 'Get a review.', files: ['draft.md', 'receipt.json'], nextStep: 'Read the receipt.',
      uncertain: ['Request may have been sent.'],
    })).id;
    writeFileSync(join(cwd, 'draft.md'), 'Do not print this change');
    writeFileSync(join(cwd, 'receipt.json'), 'Private contents');
    new RunStore(cwd, 'another-task').save({
      cwd, status: 'paused', goal: 'Run tests.', updatedAt: '2021-01-02T00:00:00Z',
      checkpoint: { source: 'agent', nextStep: 'Private unrelated action.' },
    });
  }, false, '', async (root, cwd) => {
    const args = ['status', '--pick'];
    const cancelled = await offlineMenu(root, cwd, [[prompt, '0']], { entry, args });
    assert.doesNotMatch(cancelled.stdout, /Read the receipt|Private|Save ID/);
    const supervised = await offlineMenu(root, cwd, [[prompt, '2']], { entry, args });
    assert.match(supervised.stdout, /Private unrelated action/);
    assert.doesNotMatch(supervised.stdout, /Resume this task|Read the receipt|Copy to a chat|Use Soft Landing/);
    return offlineMenu(root, cwd, [[prompt, '1']], { entry, args });
  });
  assert.equal(stderr, '');
  assert.match(stdout, /Changed +draft\.md\nCreated +receipt\.json/);
  assert.match(stdout, /Uncertain +Request may have been sent/);
  assert.match(stdout, /Next +Verify before retrying/);
  assert.ok(stdout.includes('Save ID: ' + id));
  assert.doesNotMatch(stdout, /Resume this task|Sign in|Private|Do not print|sha256/);
});

test('if another save arrives during selection the picker keeps the chosen ID and flags the new save', async t => {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'soft landing arriving ')));
  t.after(() => rmSync(root, { force: true, recursive: true }));
  const cwd = join(root, 'project');
  mkdirSync(cwd);
  const { call } = checkpointTools(cwd);
  const save = nextStep => JSON.parse(call('save_checkpoint', {
    goal: 'Confirm the upload.', files: ['private-draft.md'], nextStep,
  }));
  const selected = save('Check the remote listing.');
  let latest;
  const { stdout, stderr } = await offlineMenu(root, cwd, [
    ['Task number (0 = exit): ', '1', () => { latest = save('Upload received. Do not retry.'); }],
  ], { entry: join(menu, '..', 'cli.js'), args: ['status', '--pick'] });
  assert.equal(stderr, '');
  assert.match(stdout, /Another save arrived[\s\S]*Check the remote listing/);
  assert.ok(stdout.includes('Save ID: ' + selected.id));
  assert.match(stdout, /same goal/);
  assert.ok(stdout.includes(latest.id));
  assert.ok(!stdout.includes('Save ID: ' + latest.id));
  assert.doesNotMatch(stdout, /Upload received/);
  const prompt = stdout.split('\nSave ID: ' + selected.id + '\n')[1];
  assert.match(prompt, /^Copy to a chat with Soft Landing\nin the original project folder\n\n  Use Soft Landing/);
  assert.ok(prompt.includes('\n  ' + selected.id + '\n'));
  assert.ok(!prompt.includes(latest.id));
  assert.doesNotMatch(prompt, /Confirm the upload|remote listing|private-draft/);
  const notes = readFileSync(join(cwd, '.soft-landing', 'runs', selected.id, 'notes.txt'), 'utf8');
  assert.ok(notes.endsWith('Moved the folder? Use status --pick to review offline.\n\n' + prompt));
  const event = await readEvent('UserPromptSubmit', [Buffer.from(JSON.stringify({
    hook_event_name: 'UserPromptSubmit', session_id: 'new', prompt: notes.split('\n\n').at(-1),
  }))]);
  assert.equal(event.invite, true);
  assert.equal(event.activationOnly, false);
});

test('a narrow picker keeps the damaged-save warning visible on every page', async t => {
  const root = mkdtempSync(join(tmpdir(), 'soft landing compact '));
  t.after(() => rmSync(root, { force: true, recursive: true }));
  const cwd = realpathSync.native(root);
  for (let i = 1; i <= 7; i++) {
    const store = new RunStore(cwd, 'notes-' + i);
    store.save({ cwd, status: 'paused', goal: 'Draft ' + i, updatedAt: '2024-06-0' + i });
    if (i === 7) writeFileSync(join(store.dir, 'state.json'), '{');
  }
  const prompt = 'Task number: ';
  const { stdout, stderr } = await offlineMenu(root, cwd, [[prompt, 'n'], [prompt, 'n'], [prompt, '0']], {
    columns: 32, rows: 16, entry: join(menu, '..', 'cli.js'), args: ['status', '--pick'],
  });
  assert.equal(stderr, '');
  const pages = stdout.split(prompt).slice(0, -1);
  assert.equal(pages.length, 3);
  for (const page of pages) {
    const lines = (page.trimStart() + prompt).split('\n');
    const rows = lines.reduce((sum, line) => sum + Math.max(1, Math.ceil(line.length / 31)), 0);
    assert.ok(rows <= 16, page);
    assert.match(page, /unreadable save may be newer/i);
  }
});

test('status --pick refuses to read a replacement folder after a selection', async t => {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'soft landing selection ')));
  t.after(() => rmSync(root, { force: true, recursive: true }));
  const cwd = join(root, 'project');
  mkdirSync(cwd);
  const entry = join(menu, '..', 'cli.js');
  const args = ['status', '--pick', '--cwd', cwd];
  const empty = await offlineMenu(root, root, [], { entry, args });
  assert.match(empty.stdout, /No tasks in this project[\s\S]*folder where you saved.*--cwd DIRECTORY/);
  assert.deepEqual(readdirSync(cwd), []);
  new RunStore(cwd, 'draft').save({ cwd, status: 'paused', goal: 'Draft.', checkpoint: { nextStep: 'Private original.' } });
  const result = await offlineMenu(root, root, [['Task number (0 = exit): ', '1', () => {
    renameSync(cwd, join(root, 'previous'));
    mkdirSync(cwd);
    new RunStore(cwd, 'draft').save({ cwd, status: 'paused', goal: 'Draft.', checkpoint: { nextStep: 'Private replacement.' } });
  }]], { entry, args, expectedCode: 1 });
  assert.match(result.stderr, /project folder changed or is unavailable/);
  assert.doesNotMatch(result.stdout + result.stderr, /Private/);
});

test('portable reviews offer the agent only for valid notes in the original project', async t => {
  const id = 'portable-1cbd091d-3714-45f6-b510-5d2fd2b19981';
  for (const condition of ['ready', 'moved', 'damaged']) {
    const { stdout, stderr } = await selectRun(t, cwd => {
      const store = new RunStore(cwd, id);
      const goal = 'Check the review.';
      store.save({ id: store.id, cwd: condition === 'moved' ? join(cwd, 'original') : cwd,
        status: 'saved', kind: 'portable', goal, checkpoint: { source: 'portable', files: [], goal,
          at: '2026-01-02T00:00:00.000Z', nextStep: condition === 'damaged' ? '' : 'Read the draft.' } });
    }, false, '', (root, cwd, steps) => offlineMenu(root, cwd,
      [...steps, ['Press Enter to return to the menu', '']], { columns: 40, rows: 16 }));
    assert.equal(stderr, '');
    const review = stdout.split('Task number (0 = back): ')[1].split('Press Enter to return')[0];
    if (condition !== 'ready') {
      assert.ok(review.includes('Save ID: ' + id));
      assert.match(review, /Offline review only\./);
      assert.match(review, condition === 'moved' ? /original project folder/ : /notes cannot be shared/);
      assert.doesNotMatch(review, /Copy to a chat|Use Soft Landing|review_checkpoint/);
    } else {
      const help = review.slice(review.indexOf('Copy to a chat')).trimEnd().split('\n');
      assert.deepEqual(help, [
        'Copy to a chat with Soft Landing',
        'in the original project folder',
        '',
        '  Use Soft Landing. Review this save.',
        '  ' + id,
        '  Check files and unconfirmed actions.',
        '  No edits or retries.',
        '  Report what changed, then stop.',
        '',
        'Or use review_checkpoint via MCP.',
      ]);
      for (const line of help) assert.ok(line.trim() === id || line.length < 40, line);
      assert.doesNotMatch(review, /Offline review only\./);
    }
    assert.doesNotMatch(stdout, /Resume this task\?/);
    assert.doesNotMatch(stdout, /Press a to add/);
  }
});

test('a moved Codex task offers no resume note', async t => {
  const { stdout, stderr } = await selectRun(t, cwd => {
    new RunStore(cwd, 'saved').save({ cwd: join(cwd, 'original'), status: 'paused', goal: 'Draft a note.' });
  }, false, '', (root, cwd, steps) => offlineMenu(root, cwd, [...steps, ['Press Enter to return to the menu', '']]));
  assert.equal(stderr, '');
  assert.match(stdout, /Offline review only/);
  assert.doesNotMatch(stdout, /Press a to add|Resume this task/);
});

test('A small terminal keeps the empty-project instructions visible above the returning menu', async t => {
  const cwd = mkdtempSync(join(tmpdir(), 'soft landing empty '));
  t.after(() => rmSync(cwd, { force: true, recursive: true }));
  const { stdout, stderr } = await offlineMenu(cwd, cwd, [
    ['Choose: ', '4'], ['Project folder', cwd],
  ], { columns: 40, rows: 18 });
  assert.equal(stderr, '');
  const [first, returned] = stdout.split('Choose: ');
  assert.match(first, /\n  3  Start/);
  const choices = text => text.match(/^  \d  .+$/gm);
  assert.deepEqual(choices(returned), choices(first));
  assert.match(returned, /No tasks in this project yet\.[\s\S]+Soft Landing, save my place\./);
  assert.match(returned, /Install the skill separately for\n  Claude Code, OpenCode or Gemini CLI\./);
  assert.doesNotMatch(returned, /INSTALL\.|save_checkpoint/);
  const result = returned.slice(returned.indexOf('No tasks')) + 'Choose: ';
  const rows = result.split('\n').reduce((n, line) => n + Math.max(1, Math.ceil(line.length / 40)), 0);
  assert.ok(rows <= 18, result);
});

test('Desktop history fits long status labels and wide goals to narrow windows', async t => {
  const cwd = realpathSync.native(mkdtempSync(join(tmpdir(), 'soft landing narrow ')));
  t.after(() => rmSync(cwd, { force: true, recursive: true }));
  for (let i = 0; i < 10; i++) {
    new RunStore(cwd, 'task-' + i).save({ cwd, status: 'creating-thread', goal: '界'.repeat(100) });
  }
  for (const [columns, prompt, row] of [
    [24, 'Task number: ', '1  ' + '界'.repeat(9) + '…\n   Check thread creati…'],
    [50, 'Task number (n = next, 0 = back): ', '1  Check thread creation | ' + '界'.repeat(10) + '…'],
  ]) {
    const { stdout, stderr } = await offlineMenu(cwd, cwd, [
      ['Choose: ', '4'], ['Project folder (paste its full path): ', cwd], [prompt, '0'],
    ], { columns });
    assert.equal(stderr, '');
    const history = stdout.slice(stdout.indexOf('Saved tasks'), stdout.indexOf(prompt));
    assert.ok(history.includes(row), history);
    for (const line of history.split('\n')) assert.ok(line.replaceAll('界', 'xx').length < columns, line);
  }
});

for (const [scenario, error] of [
  ['missing', /Notice: No saved state for run missing/],
  ['malformed', /Notice: .*JSON/],
]) {
  test(`Desktop menu reports a ${scenario} state file and returns to the menu`, async t => {
    const { stdout, stderr } = await selectRun(t, cwd => {
      const store = new RunStore(cwd, scenario);
      mkdirSync(store.dir, { recursive: true });
      if (scenario === 'malformed') writeFileSync(join(store.dir, 'state.json'), 'invalid JSON');
    }, false);
    assert.match(stdout, /Cannot read saved state/);
    assert.match(stderr, error);
    assert.ok(!stdout.includes('Files compared with this save') && !stdout.includes(resumePrompt));
  });
}

const configPrompt = 'Warn/pause (e.g. 30/15), JSON file path or Enter for defaults: ';
const profile = {
  timeZone: 'Etc/UTC',
  days: Object.fromEntries(['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'].map(day => [
    day, { warningRemaining: 100, handoffRemaining: 99 },
  ])),
};

test('a failed live check keeps the selected task available for review or retry', async t => {
  const { stdout, stderr } = await selectRun(t, cwd => {
    const store = new RunStore(cwd, 'saved');
    store.save({ cwd, id: store.id, status: 'paused', config: { mode: 'finish' } });
  }, true, 'q');
  assert.match(stderr, /Could not check live quota.*CODEX_BIN/);
  assert.equal(stdout.split(resumePrompt).length, 3);
  assert.doesNotMatch(stdout, /Checking quota before starting/);
});

test('Desktop live check uses the saved profile once and returns without resuming', async t => {
  const { stdout, stderr } = await selectRun(t, cwd => {
    const store = new RunStore(cwd, 'saved');
    store.save({ id: store.id, cwd, status: 'waiting-for-budget', config: { weekdayThresholds: profile } });
    const fixture = new URL('./fixtures/task-server.js', import.meta.url);
    writeFileSync(join(cwd, 'app-server'), 'import(' + JSON.stringify(fixture.href) + ');\n');
  }, true, 'q', async (root, cwd, steps) => {
    const log = join(root, 'requests.log');
    const result = await driveMenu({ cwd, steps, env: {
      CODEX_BIN: process.execPath, TEST_QUOTA_LOG: log, SystemRoot: process.env.SystemRoot || '',
    } });
    assert.equal(readFileSync(log, 'utf8'), 'initialize\ninitialized\naccount/rateLimits/read\n');
    return result;
  });
  assert.equal(stderr, '');
  const [preview, live] = stdout.split(resumePrompt);
  assert.match(preview, /Saved quota check \(offline\)/);
  assert.match(preview, /Saved thresholds: warn at 20%, pause at 5%/);
  assert.match(preview, /weekday rule.*warn at 100%, pause at 99%/);
  assert.doesNotMatch(preview, /Live quota using/);
  assert.match(live, /Live quota using saved task settings/);
  assert.match(live, /Thresholds: warn at 20%, pause at 5%/);
  assert.match(live, /weekday profile.*handoff at 99%/);
  assert.match(live, /Quota blocks resume/);
});

test('Ctrl+C cancels a live check without leaving the selected task or exiting the menu', async t => {
  const { stdout, stderr } = await selectRun(t, cwd => {
    new RunStore(cwd, 'saved').save({ cwd, status: 'paused', config: { mode: 'finish' } });
    writeFileSync(join(cwd, 'app-server'), 'process.stdin.resume();\n');
  }, true, 'q', async (root, cwd, steps) => {
    const guard = join(root, 'terminal.cjs');
    writeFileSync(guard, 'process.stdin.isTTY = process.stdout.isTTY = true; process.stdin.setRawMode = () => {};');
    const interrupt = Buffer.from([3]);
    steps.splice(-1, 0, ['Checking live quota', interrupt]);
    steps.push(['Choose: ', '1'], ['Checking setup', interrupt], ['Choose: ', '2'], ['Checking live quota', interrupt]);
    return driveMenu({ cwd, steps, guard, env: { CODEX_BIN: process.execPath, SystemRoot: process.env.SystemRoot || '' } });
  });
  assert.equal((stdout + stderr).match(/Check cancelled\./g)?.length, 3);
  assert.equal(stdout.split(resumePrompt).length, 3);
  assert.doesNotMatch(stdout, /Checking quota before starting/);
});

test('a reply during a quota check cannot confirm the subsequent resume prompt', async t => {
  const { stdout, stderr } = await selectRun(t, cwd => {
    const store = new RunStore(cwd, 'saved');
    store.save({ id: store.id, cwd, status: 'paused', config: { mode: 'finish' } });
    const fixture = new URL('./fixtures/task-server.js', import.meta.url);
    writeFileSync(join(cwd, 'app-server'), 'setTimeout(() => import(' + JSON.stringify(fixture.href) + '), 100);\n');
  }, true, 'q', async (root, cwd, steps) => {
    const log = join(root, 'requests.log');
    const guard = join(root, 'terminal.cjs');
    writeFileSync(guard, 'process.stdin.isTTY = process.stdout.isTTY = true; process.stdin.setRawMode = () => {};');
    steps.splice(-1, 0, ['Checking live quota', 'yes']);
    const result = await driveMenu({ cwd, steps, guard, env: {
      CODEX_BIN: process.execPath, TEST_QUOTA_LOG: log, SystemRoot: process.env.SystemRoot || '',
    } });
    assert.equal(readFileSync(log, 'utf8'), 'initialize\ninitialized\naccount/rateLimits/read\n');
    return result;
  });
  assert.equal(stderr, '');
  assert.match(stdout, /Default provider check passed/);
  assert.doesNotMatch(stdout, /Checking quota before starting/);
});

const taskPrompt = 'What should Codex do in this project? ';
const startPrompt = 'Start this task? (y/N): ';

test('Desktop start reports a missing Codex before asking for the task', async t => {
  const root = mkdtempSync(join(tmpdir(), 'soft landing missing Codex '));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const { stdout, stderr } = await offlineMenu(root, root, [
    ['Choose: ', '3'], ['Project folder', root],
  ]);
  assert.match(stderr, /CODEX_BIN/);
  assert.equal(stdout.includes(taskPrompt), false);
  assert.deepEqual(readdirSync(root), ['guard.cjs']);
});

test('Desktop start checks the installed profile before task entry and accepts a portable profile', async t => {
  const root = mkdtempSync(join(tmpdir(), 'soft landing profiles '));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const app = join(root, 'app');
  const runtime = join(app, 'runtime');
  mkdirSync(runtime, { recursive: true });
  cpSync(join(menu, '..'), join(app, 'src'), { recursive: true });
  cpSync(join(menu, '..', '..', 'package.json'), join(app, 'package.json'));
  const options = { entry: join(app, 'src', 'menu.js'), env: { CODEX_BIN: process.execPath } };
  const start = [['Choose: ', '3'], ['Project folder', root]];
  const profile = join(runtime, 'codex-home.txt');
  writeFileSync(profile, join(root, 'other profile'));
  const installed = await offlineMenu(root, root, start, options);
  assert.match(installed.stderr, /CODEX_HOME differs/);
  assert.doesNotMatch(installed.stdout, /INSTALL\./);
  assert.equal(installed.stdout.includes(taskPrompt), false);

  rmSync(profile);
  writeFileSync(join(runtime, 'portable.txt'), 'portable\n');
  const portable = await offlineMenu(root, root, [
    ['Choose: ', '4'], ['Project folder', root], ...start, [taskPrompt, '/cancel'],
  ], { ...options, columns: 40, rows: 16 });
  assert.equal(portable.stderr, '');
  const [first, empty] = portable.stdout.split('Choose: ');
  const installer = process.platform === 'win32' ? 'INSTALL.cmd' : 'INSTALL.command';
  for (const screen of [first, empty.slice(empty.indexOf('No tasks'))]) {
    assert.ok(screen.includes(installer + ' adds the Codex skill.'), screen);
    if (screen === first) assert.match(screen, /Use Soft Landing\.\n    Save my place at each milestone\./);
    else assert.match(screen, /Soft Landing, save my place\./);
    assert.ok(screen.trimStart().split('\n').length <= 16, screen);
    for (const line of (screen + 'Choose: ').split('\n')) assert.ok(line.length < 40, line);
  }
  assert.deepEqual(readdirSync(root).sort(), ['app', 'guard.cjs']);
});

async function startTask(t, { configChoice = () => '', projectChoice = path => path,
  afterConfig = [[startPrompt, 'y']], steps, terminal = false, signedOut = false } = {}) {
  const cwd = realpathSync.native(mkdtempSync(join(tmpdir(), "Editor's $ menu start ")));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  // A project config would warn immediately if it were implicitly loaded.
  writeFileSync(join(cwd, 'soft-landing.json'), JSON.stringify({ warningRemaining: 100, mode: 'pause' }));
  const selected = join(cwd, "Editor's quota profile.json");
  writeFileSync(selected, JSON.stringify({ weekdayThresholds: profile }));
  const malformed = join(cwd, 'malformed profile.json');
  writeFileSync(malformed, '{');
  const invalid = join(cwd, 'invalid profile.json');
  writeFileSync(invalid, JSON.stringify({ weekdayThresholds: { ...profile, timeZone: 'Invalid/Zone' } }));

  const fixture = fileURLToPath(new URL('./fixtures/task-server.js', import.meta.url));
  const launchMarker = join(cwd, 'fixture-launched');
  const guard = join(cwd, 'fixture.cjs');
  writeFileSync(guard, `
    if (${terminal}) process.stdin.isTTY = process.stdout.isTTY = true;
    const assert = require('node:assert/strict');
    const child = require('node:child_process');
    const spawn = child.spawn;
    child.spawn = (executable, args, options) => {
      assert.equal(executable, process.execPath);
      assert.deepEqual(args, ['app-server', '--listen', 'stdio://']);
      require('node:fs').writeFileSync(${JSON.stringify(launchMarker)}, 'launched');
      return spawn(process.execPath, [${JSON.stringify(fixture)}], options);
    };
    require('node:module').syncBuiltinESMExports();
  `);
  const result = await driveMenu({
    cwd, guard,
    env: { CODEX_BIN: process.execPath, SystemRoot: process.env.SystemRoot || '', TEST_SIGNED_OUT: signedOut ? '1' : '' },
    steps: [
      ['Choose: ', '3'],
      ['Project folder (paste its full path): ', projectChoice(cwd)],
      ...(steps ?? [
        [taskPrompt, 'Synthetic task\n.'],
        [configPrompt, configChoice({ cwd, selected, malformed, invalid })],
        ...afterConfig,
      ]),
    ],
  });
  return { ...result, runs: listRuns(cwd), launched: existsSync(launchMarker) };
}

test('Desktop start with a blank config uses defaults even when a project config exists', async t => {
  const { runs, stdout, stderr, launched } = await startTask(t);
  assert.match(stdout, /Defaults: 5h warn at 15%, pause at 5%/);
  assert.match(stdout.split(startPrompt)[0], /Quota remaining: 5h warn at 15%, pause at 5% \| 7d warn at 10%, pause at 3% \| other warn at 20%, pause at 5%/);
  assert.equal(runs[0].config.warningRemaining, 20);
  assert.equal(runs[0].config.handoffRemaining, 5);
  assert.equal(launched, true);
  assert.equal(stderr, '');
  assert.equal(runs.length, 1);
  assert.equal(runs[0].status, 'turn-completed');
  assert.match(stdout, /Checking quota before starting…\nCodex is running\. Press Ctrl\+C once to request a pause\.[\s\S]*Turn completed/);
  assert.equal(Object.hasOwn(runs[0].config, 'weekdayThresholds'), false);
  assert.deepEqual(runs[0].warnings, []);
});

test('a saved but signed-out task points back to the menu without claiming it ran', async t => {
  const { runs, stdout, stderr } = await startTask(t, { signedOut: true });
  assert.match(stderr, /Task saved\. Choose 5 to sign in with ChatGPT, then 4 to return/);
  assert.doesNotMatch(stdout, /Codex is running|Turn completed/);
  assert.equal(runs.length, 1);
  assert.equal(runs[0].goal, 'Synthetic task');
  assert.equal(runs[0].threadId, null);
});

test('Desktop start previews and saves a threshold pair without a config file', async t => {
  const { runs, stdout, stderr } = await startTask(t, { configChoice: () => '30/15' });
  assert.equal(stderr, '');
  assert.match(stdout.split(startPrompt)[0], /Quota remaining: warn at 30%, pause at 15%/);
  assert.equal(runs[0].config.warningRemaining, 30);
  assert.equal(runs[0].config.handoffRemaining, 15);
  assert.equal(runs[0].config.mode, 'finish');
});

test('a confirmation typo keeps the multiline task and accepts an explicit yes', async t => {
  const { runs, stdout, stderr } = await startTask(t, { steps: [
    [taskPrompt, 'Review the draft.\nKeep the title.\n.'], [configPrompt, '30/15'],
    [startPrompt, 'ye'], [startPrompt, 'YES'],
  ] });
  assert.match(stderr, /Choose y, n/);
  assert.equal(stdout.split(startPrompt).length, 3);
  assert.equal(runs.length, 1);
  assert.equal(runs[0].goal, 'Review the draft.\nKeep the title.');
  assert.equal(runs[0].config.handoffRemaining, 15);
});

test('Desktop start lets users correct invalid thresholds without retyping the task', async t => {
  const { runs, stdout, stderr } = await startTask(t, { steps: [
    [taskPrompt, 'Keep the original instructions.\n.'],
    [configPrompt, '15/30'], [configPrompt, '30/'], [configPrompt, '30.5% / 12.5%'], [startPrompt, 'y'],
  ] });
  assert.match(stderr, /warning must be higher than the pause/);
  assert.match(stderr, /for example 30\/15/);
  assert.equal(stdout.split(startPrompt).length, 2);
  assert.match(stdout, /Quota remaining: warn at 30\.5%, pause at 12\.5%/);
  assert.equal(runs[0].goal, 'Keep the original instructions.');
  assert.equal(runs[0].config.warningRemaining, 30.5);
  assert.equal(runs[0].config.handoffRemaining, 12.5);
});

test('Desktop start asks for clarification when a pair also names a file', async t => {
  const { runs, stdout, stderr } = await startTask(t, {
    configChoice: ({ cwd }) => {
      mkdirSync(join(cwd, '30'));
      writeFileSync(join(cwd, '30', '15'), JSON.stringify({ warningRemaining: 45, handoffRemaining: 25 }));
      return '30/15';
    },
    afterConfig: [[configPrompt, './30/15'], [startPrompt, 'y']],
  });
  assert.match(stderr, /also names a path/);
  assert.equal(stdout.split(startPrompt).length, 2);
  assert.match(stdout, /Quota remaining: warn at 45%, pause at 25%/);
  assert.equal(runs[0].config.warningRemaining, 45);
  assert.equal(runs[0].config.handoffRemaining, 25);
});

test('Desktop start uses the reviewed weekday settings even if the file changes at confirmation', async t => {
  let file;
  const { runs, stdout } = await startTask(t, {
    configChoice: ({ selected }) => { file = selected; return selected; },
    afterConfig: [[startPrompt, 'y', () => writeFileSync(file, '{}')]],
  });
  const preview = stdout.split(startPrompt)[0];
  assert.ok(preview.includes('Configuration: ' + file));
  assert.match(preview, /Quota remaining: 5h warn at 15%, pause at 5% \| 7d warn at 10%, pause at 3% \| other warn at 20%, pause at 5%/);
  assert.match(preview, /5-hour window \(\w+, Etc\/UTC, weekday rule\): warn at 100%, pause at 99%/);
  assert.deepEqual(runs[0].config.weekdayThresholds, profile);
  assert.equal(runs[0].warnings[0].warnings[0].severity, 'warning');
});

test('Desktop preview shows the actual pause level and read-only access on a fallback day', async t => {
  const { stdout, stderr, launched } = await startTask(t, {
    configChoice: ({ selected }) => {
      const otherDay = new Date(Date.now() + 3 * 86400000).toUTCString().slice(0, 3).toLowerCase();
      writeFileSync(selected, JSON.stringify({
        warningRemaining: 35, handoffRemaining: 15, mode: 'pause', sandbox: 'read-only',
        weekdayThresholds: { timeZone: 'Etc/UTC', days: { [otherDay]: profile.days.mon } },
      }));
      return selected;
    },
    afterConfig: [[startPrompt, 'n']],
  });
  assert.equal(stderr, '');
  assert.equal(launched, false);
  const preview = stdout.split(startPrompt)[0];
  assert.match(preview, /Quota remaining: pause at 35%/);
  assert.match(preview, /5-hour window \(\w+, Etc\/UTC, fallback\): pause at 35%/);
  assert.match(preview, /read-only sandbox/);
  assert.doesNotMatch(preview, /pause at 15%|can edit project files/);
});

test('Desktop readline edits keep the corrected task, including its final constraints', async t => {
  const { stderr, runs } = await startTask(t, { terminal: true, steps: [
    [taskPrompt, Buffer.from('Discard this')],
    ['Discard this', Buffer.from('\x15')], // Ctrl+U redraws the empty prompt.
    [taskPrompt, Buffer.from('Do not delete')],
    ['Do not delete', Buffer.from('\x17')], // Ctrl+W removes one word.
    ['Do not ', Buffer.from('edti\x7f\x7fit')], // Fast corrections can arrive together.
    ['it', ' any files.\nCheck\tthe draft.\n.'],
    [configPrompt, ''], [startPrompt, 'y'],
  ] });
  assert.equal(stderr, '');
  assert.equal(runs[0].goal, 'Do not edit any files.\nCheck\tthe draft.');
});

for (const command of ['.', '/cancel']) {
  test('Desktop start keeps a pasted final ' + command + ' literal when Enter follows the paste', async t => {
    const goal = 'Review 日本語 🎨\n\n.\n/cancel\n' + command;
    const { runs, stderr } = await startTask(t, { terminal: true, steps: [
      [taskPrompt, Buffer.from('\x1b[200~' + goal.replaceAll('\n', '\r\n') + '\x1b[201~')],
      ['日本語', '\n.'],
      [configPrompt, ''], [startPrompt, 'y'],
    ] });
    assert.equal(stderr, '');
    assert.equal(runs[0].goal, goal);
  });
}

for (const [label, terminal, input] of [
  ['bracketed paste', true, [
    [taskPrompt, Buffer.from('\x1b[200~Do not edit')],
    ['Do not edit', Buffer.from('\x15')],
    [taskPrompt, 'Edit\x1b[201~\n.'],
  ]],
  ['unmarked paste', true, [[taskPrompt, 'Do not edit\x15Edit\n.']]],
  ['submitted text with backspaces', true, [[taskPrompt, 'Do not\x08\x08\x08\x08 edit files.\n.']]],
  ['a confirmation with Backspace', true, [[taskPrompt, 'Draft\n.'], [configPrompt, ''], [startPrompt, 'n\x7fy']]],
  ['a confirmation with Delete', true, [[taskPrompt, 'Draft\n.'], [configPrompt, ''], [startPrompt, 'n\x1b[H\x1b[3~y']]],
  ['redirected input', false, [[taskPrompt, 'Do not edit\x15Edit\n.']]],
]) {
  test('Desktop start rejects editing controls in ' + label, async t => {
    const { stderr, launched, runs } = await startTask(t, { terminal, steps: input });
    assert.match(stderr, /Unexpected input/);
    assert.equal(launched, false);
    assert.deepEqual(runs, []);
  });
}

test('Desktop start previews and sends all pasted lines, including constraints and blank lines', async t => {
  const task = '--review the draft\n\n  Compare versions\tA and B\nDo not change any files.';
  const { stdout, stderr, runs, launched } = await startTask(t, { steps: [
    [taskPrompt, task.replaceAll('\n', '\r\n') + '\r\n.'],
    [configPrompt, ''],
    [startPrompt, 'Y'],
  ] });
  assert.equal(stderr, '');
  assert.equal(launched, true);
  assert.equal(runs.length, 1);
  assert.equal(runs[0].goal, task);
  const [beforeConfirmation] = stdout.split(startPrompt);
  assert.match(beforeConfirmation, /Finish with \. on its own line/);
  assert.match(beforeConfirmation, /Quota remaining: 5h warn at 15%, pause at 5% \| 7d warn at 10%, pause at 3% \| other warn at 20%, pause at 5%\nTask:\n  --review the draft\n  \n    Compare versions\tA and B\n  Do not change any files\.\n\nThis task uses your Codex quota and can edit project files\./);
});

for (const [label, steps, notice] of [
  ['empty task', [[taskPrompt, '  \n\n.']], /Please enter a task/],
  ['cancelled entry', [[taskPrompt, 'Draft\n/cancel']]],
  ['EOF during entry', [[taskPrompt, null]]],
  ['terminal controls', [[taskPrompt, 'Draft\n\x1b[2JDo not edit\n.']], /Unexpected input/],
  ['extra lines after the terminator', [[taskPrompt, 'Draft\n.\n\ny']], /Unexpected input/],
  ['unfinished text after the terminator', [[taskPrompt, Buffer.from('Draft\n.\nMore instructions')]], /Unexpected input/],
  ['EOF at settings', [[taskPrompt, 'Draft\n.'], [configPrompt, null]]],
  ['cancelled thresholds', [[taskPrompt, 'Draft\n.'], [configPrompt, '/cancel']]],
  ['empty quoted path', [[taskPrompt, 'Draft\n.'], [configPrompt, '""'], [configPrompt, '/cancel']], /Enter a JSON file path/],
  ['extra config lines', [[taskPrompt, 'Draft\n.'], [configPrompt, '\ny']], /Unexpected input/],
  ['extra confirmation lines', [[taskPrompt, 'Draft\n.'], [configPrompt, ''], [startPrompt, 'y\n5']], /Unexpected input/],
  ['declined confirmation', [[taskPrompt, 'Draft\n.'], [configPrompt, ''], [startPrompt, '']]],
  ['explicit no', [[taskPrompt, 'Draft\n.'], [configPrompt, ''], [startPrompt, 'No']]],
  ['EOF at confirmation', [[taskPrompt, 'Draft\n.'], [configPrompt, ''], [startPrompt, null]]],
]) {
  test(`Desktop start leaves the project untouched on ${label}`, async t => {
    const { stdout, stderr, runs, launched } = await startTask(t, { steps });
    assert.equal(launched, false);
    assert.deepEqual(runs, []);
    if (notice) assert.match(stderr, notice);
    else assert.equal(stderr, '');
    assert.doesNotMatch(stdout, /\x1b|Run: /);
  });
}

for (const [label, choice] of [
  ['unquoted', path => path],
  ['double quoted', path => `"${path}"`],
  ['PowerShell quoted', path => `'${path.replaceAll("'", "''")}'`],
  ['shell quoted', path => `'${path.replaceAll("'", "'\\''")}'`],
  ...(process.platform === 'win32' ? [] : [['dragged into Terminal', path => path.replace(/[ '$]/g, '\\$&')]]),
]) {
  test(`Desktop start accepts project and profile paths with spaces and apostrophes (${label})`, async t => {
    const { runs, stderr, launched } = await startTask(t, { projectChoice: choice, configChoice: ({ selected }) => choice(selected) });
    assert.equal(launched, true);
    assert.equal(runs.length, 1);
    assert.equal(runs[0].status, 'turn-completed');
    assert.deepEqual(runs[0].config.weekdayThresholds, profile);
    assert.equal(runs[0].warnings[0].warnings[0].severity, 'warning');
    assert.match(stderr, /5-hour window.*100% remaining.*Save requested/);
    assert.doesNotMatch(stderr, /"severity"|SOFT LANDING WARNING/);
  });
}

for (const [label, choice, notice] of [
  ['a missing file', ({ cwd }) => join(cwd, 'missing profile.json'), /Notice: Configuration file not found.*missing profile\.json/],
  ['malformed JSON', ({ malformed }) => malformed, /Notice: .*JSON/],
  ['an invalid profile', ({ invalid }) => invalid, /Notice: weekdayThresholds\.timeZone must be a named IANA time zone/],
]) {
  test(`Desktop start reports ${label} before launching the app-server`, async t => {
    const { runs, stdout, stderr, launched } = await startTask(t, {
      configChoice: choice, afterConfig: [[configPrompt, '/cancel']],
    });
    assert.ok(!stdout.includes(startPrompt));
    assert.match(stderr, notice);
    assert.equal(launched, false);
    assert.deepEqual(runs, []);
  });
}

async function reviewDraft(t, answers) {
  const cwd = realpathSync.native(mkdtempSync(join(tmpdir(), 'soft landing edited draft ')));
  t.after(() => rmSync(cwd, { force: true, recursive: true }));
  const store = new RunStore(cwd, 'saved');
  const draft = join(cwd, 'draft.md');
  writeFileSync(draft, 'Draft A');
  store.checkpoint({ files: ['draft.md'] }, {
    cwd, status: 'paused', goal: 'Review the draft', threadId: 'package-thread',
    config: { mode: 'finish' }, monitor: { expected: {}, sent: {}, ordinaryUsageBlocked: false },
  });
  const fixture = new URL('./fixtures/task-server.js', import.meta.url);
  writeFileSync(join(cwd, 'app-server'), 'import(' + JSON.stringify(fixture.href) + ');\n');
  const log = join(cwd, 'requests.log');
  const { stdout, stderr } = await driveMenu({
    cwd, env: { CODEX_BIN: process.execPath, TEST_QUOTA_LOG: log, SystemRoot: process.env.SystemRoot || '' },
    steps: [
      ['Choose: ', '4'],
      ['Project folder (paste its full path): ', cwd],
      ['Task number (0 = back): ', '1'],
      ...answers.flatMap(([answer, text]) => answer === 'a'
        ? [[resumePrompt, answer], [notePrompt, text]]
        : [[resumePrompt, answer, text && (() => writeFileSync(draft, text))]]),
    ],
  });
  assert.equal(stderr, '');
  const requests = readFileSync(log, 'utf8');
  assert.equal(requests.split('turn/start').length - 1, 1);
  return { stdout, store, requests, draft };
}

test('the latest note survives quota and file rechecks and only enters the confirmed turn', async t => {
  const note = '--review was queued. Keep my edit.';
  const { stdout, store } = await reviewDraft(t, [
    ['a', 'Old note'], ['a', note], ['q'], ['y', 'Draft B'], ['y'],
  ]);
  const [initial, first, edited, live, refreshed, confirmed] = stdout.split(resumePrompt);
  assert.match(initial, /Press a to add a note for Codex/);
  assert.match(first, /Draft note for Codex: Old note\nPress a to edit or clear/);
  assert.match(live, /Default provider check passed/);
  assert.match(refreshed, /Files changed since the preview/);
  for (const preview of [edited, live, refreshed]) {
    assert.ok(preview.includes('Draft note for Codex: ' + note));
    assert.doesNotMatch(preview, /Old note|Checking quota before starting/);
  }
  assert.match(confirmed, /Turn completed/);
  assert.equal(store.load().priorGuidance, note);
});

test('an empty edit clears the note before resuming', async t => {
  const { stdout, store } = await reviewDraft(t, [['a', 'Old note'], ['a', ''], ['y']]);
  assert.doesNotMatch(stdout.split(resumePrompt)[2], /Old note|Draft note/);
  assert.equal(store.load().priorGuidance, undefined);
});

test('a signed-out resume keeps the unsent draft available to edit or discard', async t => {
  const note = 'Review already queued. Do not send it again.';
  const edited = 'Review 42 is queued. Read only.';
  const { stdout, stderr } = await selectRun(t, cwd => {
    new RunStore(cwd, 'saved').save({
      cwd, status: 'waiting-for-budget', goal: 'Queue the review.', config: { mode: 'finish' },
      pendingResumePrompt: 'Keep my title.',
    });
    writeFileSync(join(cwd, '.soft-landing', '.gitignore'), '*\n');
    const fixture = new URL('./fixtures/task-server.js', import.meta.url);
    writeFileSync(join(cwd, 'app-server'), 'import(' + JSON.stringify(fixture.href) + ');\n');
  }, true, 'a', async (root, cwd, steps) => {
    const log = join(root, 'requests.log');
    const result = await driveMenu({
      cwd, steps: [...steps, [notePrompt, note], [resumePrompt, 'y'], [resumePrompt, 'a'], [notePrompt, edited], [resumePrompt, '']],
      env: { CODEX_BIN: process.execPath, TEST_QUOTA_LOG: log, TEST_SIGNED_OUT: '1', SystemRoot: process.env.SystemRoot || '' },
    });
    assert.equal(readFileSync(log, 'utf8'), 'initialize\ninitialized\naccount/read\n');
    return result;
  });
  assert.match(stderr, /did not save or send your note/i);
  assert.match(stderr, /copy.*before leaving/i);
  assert.doesNotMatch(stderr, /Task saved/);
  const [, , afterRefusal, afterEdit] = stdout.split(resumePrompt);
  assert.ok(afterRefusal.includes('Draft note for Codex: ' + note));
  assert.ok(afterEdit.includes('Draft note for Codex: ' + edited));
  assert.ok(!afterEdit.includes(note));
});

test('checking quota keeps a note in the menu without saving it or starting a turn', async t => {
  const { stdout, stderr } = await selectRun(t, cwd => {
    new RunStore(cwd, 'saved').save({ cwd, status: 'paused', config: { mode: 'finish' } });
    const fixture = new URL('./fixtures/task-server.js', import.meta.url);
    writeFileSync(join(cwd, 'app-server'), 'import(' + JSON.stringify(fixture.href) + ');\n');
  }, true, 'a', async (root, cwd, steps) => {
    const log = join(root, 'requests.log');
    const result = await driveMenu({
      cwd, steps: [...steps, [notePrompt, 'Review queued.'], [resumePrompt, 'q'], [resumePrompt, '']],
      env: { CODEX_BIN: process.execPath, TEST_QUOTA_LOG: log, SystemRoot: process.env.SystemRoot || '' },
    });
    assert.equal(readFileSync(log, 'utf8'), 'initialize\ninitialized\naccount/rateLimits/read\n');
    return result;
  });
  assert.equal(stderr, '');
  assert.match(stdout, /Default provider check passed[\s\S]+Draft note for Codex: Review queued\./);
});

for (const [label, replies, notice] of [
  ['cancelled entry', [[notePrompt, '/cancel']]],
  ['EOF at entry', [[notePrompt, null]]],
  ['declined resume', [[notePrompt, 'Keep the edit.'], [resumePrompt, 'n']]],
  ['EOF at confirmation', [[notePrompt, 'Keep the edit.'], [resumePrompt, null]]],
  ['pasted confirmation', [[notePrompt, 'Keep the edit.\ny']], /Unexpected input/],
  ['pasted partial line', [[notePrompt, Buffer.from('Keep the edit.\ny')]], /Unexpected input/],
  ['terminal controls', [[notePrompt, 'Keep\x1b[2Jthe edit.']], /Unexpected input/],
]) {
  test('a draft note leaves the saved task untouched on ' + label, async t => {
    const { stdout, stderr } = await selectRun(t, cwd => {
      new RunStore(cwd, 'saved').save({ cwd, status: 'paused', goal: 'Read my draft.', pendingResumePrompt: 'Keep my title.' });
    }, true, 'a', (root, cwd, steps) => offlineMenu(root, cwd, [...steps, ...replies]));
    if (notice) assert.match(stderr, notice);
    else assert.equal(stderr, '');
    assert.doesNotMatch(stdout, /Checking quota before starting/);
  });
}

test('sharing a checkpoint excludes the draft note and leaves the task untouched', async t => {
  const { stdout, stderr } = await selectRun(t, cwd => {
    new RunStore(cwd, 'saved').checkpoint({ source: 'agent', goal: 'Review draft', nextStep: 'Read it.', files: [] },
      { cwd, status: 'paused', goal: 'Review draft' });
  }, true, 'a', (root, cwd, steps) => offlineMenu(root, cwd, [
    ...steps, [notePrompt, 'Private note'], [resumePrompt, 's'], ['Agent (', '1'], ['Press Enter to return', ''],
  ]));
  assert.equal(stderr, '');
  const [local, shared] = stdout.split('Offline preview.');
  assert.match(local, /Draft note for Codex: Private note/);
  assert.match(shared, /Review draft[\s\S]+--share/);
  assert.doesNotMatch(shared, /Private note/);
});

test('checking quota can discover a new window without invalidating the reviewed task', async t => {
  const { stdout, store, requests } = await reviewDraft(t, [['q'], ['Yes']]);
  assert.match(stdout, /5-hour window.*75% remaining/);
  assert.match(stdout, /Default provider check passed[\s\S]+Turn completed/);
  assert.doesNotMatch(stdout, /soft-landing-checkpoint|--run |checkpoint-\d+.*\.json/);
  assert.equal(store.load().status, 'turn-completed');
  assert.match(requests, /account\/rateLimits\/read[\s\S]+thread\/resume\naccount\/rateLimits\/read\nturn\/start/);
});

test('the menu requests confirmation again for each edit since the preview, even if both show Changed', async t => {
  const { stdout, draft } = await reviewDraft(t, [['q', 'Draft B'], ['y'], ['y', 'Draft C'], ['y']]);
  const [initial, live, second, third, confirmed] = stdout.split(resumePrompt);
  assert.match(initial, /Unchanged +draft\.md/);
  assert.match(live, /Default provider check passed/);
  for (const preview of [second, third]) {
    assert.match(preview, /Files changed since the preview[\s\S]*Changed +draft\.md/);
    assert.doesNotMatch(preview, /Checking quota before starting|[a-f0-9]{64}/);
  }
  assert.match(confirmed, /Checking quota before starting[\s\S]*Turn completed/);
  assert.equal(readFileSync(draft, 'utf8'), 'Draft C');
});

test('ambiguous pasted folders require an exact quoted path before sharing', { skip: process.platform === 'win32' }, async t => {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'soft landing aliases ')));
  t.after(() => rmSync(root, { force: true, recursive: true }));
  for (const [literal, other] of [['Team ', 'Team'], ['Main\\ Folder', 'Main Folder']]) {
    const cwd = join(root, literal);
    mkdirSync(cwd);
    mkdirSync(join(root, other));
    const setup = [['Choose: ', '7'], ['Agent (', '1']];
    const { stdout, stderr } = await offlineMenu(root, root, [
      ...setup, ['Project folder', cwd], ...setup, ['Project folder', '"' + cwd + '"'], ['Press Enter to return', ''],
    ]);
    assert.match(stderr, /multiple paths.*double quotes/);
    const settings = stdout.match(/^\{[\s\S]*?^\}$/gm);
    assert.equal(settings.length, 1);
    assert.equal(JSON.parse(settings[0]).mcpServers['soft-landing'].args.at(-1), cwd);
  }
});

test('Desktop MCP setup prints project JSON without opening clients or writing settings', async t => {
  const root = mkdtempSync(join(tmpdir(), 'soft landing MCP '));
  t.after(() => rmSync(root, { force: true, recursive: true }));
  const cwd = join(realpathSync.native(root), "Editor's $ draft 中文");
  mkdirSync(cwd);
  for (const choice of ['1', '2']) {
    const { stdout, stderr } = await offlineMenu(root, cwd, [
      ['Choose: ', '7'], ['Agent (', choice],
      ['Project folder (paste its full path): ', cwd], ['Press Enter to return', ''],
    ]);
    assert.equal(stderr, '');
    const config = JSON.parse(stdout.match(/^\{[\s\S]*?^\}$/m)[0]);
    const args = [join(menu, '..', 'cli.js'), 'mcp', '--cwd', cwd];
    assert.deepEqual(config, choice === '1'
      ? { mcpServers: { 'soft-landing': { type: 'stdio', command: process.execPath, args } } }
      : { mcp: { servers: { soft_landing: { type: 'local', command: [process.execPath, ...args] } } } });
    assert.match(stdout, /No quota monitoring or automatic pause/);
    assert.ok(stdout.includes(choice === '1' ? 'claude mcp list' : 'soft_landing from mcp.servers'));
    assert.match(stdout, /all portable saves/);
    assert.ok(stdout.includes(join(cwd, choice === '1' ? '.mcp.json' : 'opencode.json')));
    assert.match(stdout, /model provider/);
    assert.match(stdout, /save_checkpoint[\s\S]+returned ID[\s\S]+review_checkpoint/);
    assert.deepEqual(readdirSync(cwd), []);
  }
  assert.deepEqual(readdirSync(root).sort(), ["Editor's $ draft 中文", 'guard.cjs']);
});

test('menu sharing previews only the outgoing checkpoint before offering pinned settings', async t => {
  const root = mkdtempSync(join(tmpdir(), 'soft landing shared '));
  t.after(() => rmSync(root, { force: true, recursive: true }));
  const cwd = join(realpathSync.native(root), 'project');
  mkdirSync(cwd);
  const store = new RunStore(cwd, 'example');
  store.checkpoint({ source: 'agent', goal: 'Edit draft', nextStep: 'Read the draft.', files: [] },
    { cwd, status: 'paused', goal: 'Private original', pendingResumePrompt: 'Private later' });
  const before = store.load();
  for (const choice of ['', '1', '2']) {
    const { stdout, stderr } = await offlineMenu(root, cwd, [
      ['Choose: ', '4'], ['Project folder (paste its full path): ', cwd], ['Task number', '1'],
      [resumePrompt, 's'], ['Agent (', choice], choice ? ['Press Enter to return', ''] : [resumePrompt, 'no'],
    ]);
    assert.equal(stderr, '');
    const output = stdout.split('Offline preview.')[1];
    assert.match(output, /Edit draft[\s\S]+Read the draft.[\s\S]+Choose a format/);
    assert.doesNotMatch(output, /Private/);
    if (!choice) {
      assert.doesNotMatch(output, /--share/);
      assert.ok(output.includes('Project: ' + cwd + '\nTask ID: example'));
      assert.match(output, /Press s to preview sharing/);
    }
    else {
      const config = JSON.parse(output.match(/^\{[\s\S]*?^\}$/gm)[1]);
      const args = choice === '1' ? config.mcpServers['soft-landing'].args : config.mcp.servers.soft_landing.command;
      assert.deepEqual(args.slice(-3, -1), [cwd, '--share']);
      assert.match(args.at(-1), /^example@[a-f0-9]{64}$/);
      assert.match(output, /review_checkpoint with ID example/);
    }
    assert.deepEqual(store.load(), before);
    assert.deepEqual(readdirSync(cwd), ['.soft-landing']);
  }
});

test('a colon in the runtime path keeps Codex and Claude wrappers usable without changing PATH', { skip: process.platform === 'win32' }, async t => {
  const cwd = realpathSync.native(mkdtempSync(join(tmpdir(), 'soft landing launch ')));
  t.after(() => rmSync(cwd, { force: true, recursive: true }));
  const bin = join(cwd, 'portable:runtime');
  mkdirSync(bin);
  symlinkSync(process.execPath, join(bin, 'node'));
  const guard = join(cwd, 'terminal.cjs');
  writeFileSync(guard, `
    process.execPath = ${JSON.stringify(join(bin, 'node'))};
    process.stdin.isTTY = process.stdout.isTTY = true;
  `);
  const wrapper = join(cwd, 'agent.cjs');
  const fixture = new URL('./fixtures/task-server.js', import.meta.url);
  writeFileSync(wrapper, `#!/usr/bin/env node
    const action = process.argv[2];
    require('node:fs').appendFileSync('calls', JSON.stringify([action, process.env.PATH]) + '\\n');
    if (action === 'app-server') import(${JSON.stringify(fixture.href)});
  `, { mode: 0o700 });
  const { stdout, stderr } = await driveMenu({
    cwd, guard, env: { HOME: cwd, TMPDIR: cwd, CODEX_BIN: wrapper, CLAUDE_BIN: wrapper, PATH: cwd },
    steps: [
      ['Choose: ', '5'],
      ['Choose: ', '8'], ['Project folder', cwd], ['Claude session ID', ''],
      ['Warn/pause', ''], ['Open Claude Code? (y/N): ', 'yes'],
    ],
  });
  assert.equal(stderr, '');
  assert.match(stdout, /Quota remaining: 5h warn at 15%.*7d warn at 10%, pause at 3%/);
  assert.match(stdout, /Press Enter to reuse/);
  const calls = readFileSync(join(cwd, 'calls'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
  assert.deepEqual(calls, [['login', cwd], ['app-server', cwd], ['--session-id', cwd]]);
});

test('Desktop reports a failed Claude exit and returns to the menu', { skip: process.platform === 'win32' }, async t => {
  const cwd = realpathSync.native(mkdtempSync(join(tmpdir(), 'soft landing Claude ')));
  t.after(() => rmSync(cwd, { force: true, recursive: true }));
  const guard = join(cwd, 'terminal.cjs');
  writeFileSync(guard, 'process.stdin.isTTY = process.stdout.isTTY = true;');
  const executable = join(cwd, 'claude');
  writeFileSync(executable, '#!/bin/sh\nexit 42\n', { mode: 0o700 });
  const { stdout, stderr } = await driveMenu({
    cwd, guard, env: { HOME: cwd, TMPDIR: cwd, CLAUDE_BIN: executable },
    steps: [
      ['Choose: ', '8'], ['Project folder', cwd], ['Claude session ID', ''],
      ['Warn/pause', ''], ['Open Claude Code? (y/N): ', 'yes'],
    ],
  });
  assert.match(stderr, /Claude Code exited with code 42\./);
  assert.doesNotMatch(stdout, /If Claude saved/);
  assert.ok(!readdirSync(cwd).some(path => path.startsWith('soft-landing-claude-')));
});

test('menu 8 warns plugin users before setup and lets them return without a project', { skip: process.platform === 'win32' }, async t => {
  const root = mkdtempSync(join(tmpdir(), 'soft landing plugin '));
  t.after(() => rmSync(root, { force: true, recursive: true }));
  const { stdout, stderr } = await offlineMenu(root, root, [
    ['Choose: ', '8'], ['Project folder', ''],
  ], { columns: 40, rows: 16 });
  assert.equal(stderr, '');
  const notice = stdout.split('Choose: ')[1].split('Project folder')[0];
  assert.match(notice, /Soft Landing plugin enabled,\nopen Claude Code normally\. Option 8\ncan add a second quota monitor\.\nPress Enter to go back\./);
  for (const line of notice.split('\n')) assert.ok(line.length < 40, line);
  assert.doesNotMatch(stdout, /Claude session ID|Warn\/pause|Open Claude Code\?/);
  assert.deepEqual(readdirSync(root), ['guard.cjs']);
});

test('Claude preview shows the selected policy and requires explicit confirmation', { skip: process.platform === 'win32' }, async t => {
  const root = mkdtempSync(join(tmpdir(), 'soft landing preview '));
  t.after(() => rmSync(root, { force: true, recursive: true }));
  const { stdout, stderr } = await offlineMenu(root, root, [
    ['Choose: ', '8'], ['Project folder (paste its full path): ', root],
    ['Claude session ID', ''], ['Warn/pause', '30/15'], ['Open Claude Code? (y/N): ', ''],
  ]);
  assert.equal(stderr, '');
  assert.match(stdout, /warn at 30%, pause at 15%/);
  assert.match(stdout, /replaces the status line/);
  assert.match(stdout, /New Claude session/);
  assert.match(stdout, /over 4 MiB skips the pause check.*[\s\S]*Open Claude Code/);
  assert.doesNotMatch(stdout, /JSON file path/);
  assert.deepEqual(readdirSync(root), ['guard.cjs']);
});

test('a checkpoint ID can be corrected before confirming a Claude session', { skip: process.platform === 'win32' }, async t => {
  const root = mkdtempSync(join(tmpdir(), 'soft landing Claude '));
  t.after(() => rmSync(root, { force: true, recursive: true }));
  const id = '1cbd091d-3714-45f6-b510-5d2fd2b19981';
  const managed = new RunStore(root);
  managed.save({ cwd: root, status: 'paused', goal: 'Edit draft' });
  const { stdout, stderr } = await offlineMenu(root, root, [
    ['Choose: ', '8'], ['Project folder (paste its full path): ', root],
    ['Claude session ID', 'portable-' + id], ['Claude session ID', managed.id], ['Claude session ID', id],
    ['Warn/pause', '30/15'], ['Open Claude Code? (y/N): ', 'No'],
  ]);
  assert.match(stderr, /session UUID.*menu 4/);
  assert.match(stderr, /Codex task ID/);
  assert.ok(stdout.includes('Resume Claude session: ' + id));
  assert.equal(stdout.split('Warn/pause').length, 2);
  assert.deepEqual(readdirSync(root).sort(), ['.soft-landing', 'guard.cjs']);
});

test('long reviews keep the selected save and verification step on the first screen', async t => {
  const root = mkdtempSync(join(tmpdir(), 'soft-landing-first-screen-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const cwd = realpathSync.native(root);
  const { call } = checkpointTools(cwd);
  writeFileSync(join(cwd, 'draft.md'), 'before');
  let selected;
  for (let i = 1; i <= 30; i++) {
    const { id } = JSON.parse(call('save_checkpoint', {
      goal: 'Review the release', files: ['draft.md', 'receipt.json'],
      completed: [i === 9 ? 'Draft ready' : 'Other private note', 'Long details '.repeat(110)],
      tests: ['Checks passed'], uncertain: ['Review request'], nextStep: 'Send again.',
    }));
    const store = new RunStore(cwd, id);
    const state = store.load();
    state.checkpoint.at = new Date(Date.UTC(2026, 0, 31 - i)).toISOString();
    writeFileSync(join(store.dir, 'state.json'), i === 30 ? '{' : JSON.stringify(state));
    if (i === 9) selected = id;
  }
  writeFileSync(join(cwd, 'draft.md'), 'after');
  writeFileSync(join(cwd, 'receipt.json'), 'private receipt');
  for (const columns of [40, 80]) {
    const cli = columns === 40;
    const options = { columns, rows: 24, ...(cli && { entry: join(menu, '..', 'cli.js'), args: ['status', '--pick'] }) };
    const start = cli ? [] : [['Choose: ', '4'], ['Project folder', cwd]];
    const task = 'Task number';
    const { stdout } = await offlineMenu(root, cwd, [
      ...start, [task, 'n'], [task, '9'], ['Enter for details', ''],
      ...(cli ? [] : [['Press Enter to return', '']]),
    ], options);
    assert.match(stdout, /unreadable save may be newer/i);
    const screen = stdout.slice(stdout.indexOf('Selected save'), stdout.indexOf('Enter for details'));
    assert.ok(screen.includes(selected), screen);
    assert.match(screen, /Done +Draft ready/);
    assert.match(screen, /Tests +Checks passed/);
    assert.match(screen, /Uncertain +Review request/);
    assert.match(screen, /Changed +draft.md/);
    assert.match(screen, /Created +receipt.json/);
    assert.match(screen, /Next +Verify before retrying/);
    assert.doesNotMatch(screen, /Long details|Send again/);
    assert.ok(screen.split('\n').reduce((n, l) => n + Math.max(1, Math.ceil(l.length / columns)), 0) < 24);
    assert.match(stdout, /Long details/);
    assert.doesNotMatch(stdout, /Other private note|private receipt/);
  }
});

test('the picker separates a quota hold, a save request and an unconfirmed submission', async t => {
  const root = mkdtempSync(join(tmpdir(), 'soft-landing-held-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const cwd = realpathSync.native(root);
  const store = new RunStore(cwd, 'review');
  for (const saved of [false, true]) {
    store.save({
      cwd, status: 'waiting-for-budget', goal: 'Draft a release note for v2.3.', lastTurnId: 'first', lastTurnCheckpointSaved: saved,
      warnings: [{ status: 'accepted', turnId: 'first' }],
      tools: { review: { type: 'mcpToolCall', status: 'failed', target: 'review / submit' } },
      checkpoint: { source: 'agent', goal: 'Review', completed: ['Draft ready'], tests: ['Tests '.repeat(250)], nextStep: 'Send again.' },
    });
    const { stdout } = await offlineMenu(root, cwd, [
      ['Choose: ', '4'], ['Project folder', cwd], ['Task number', '1'], ['Enter for details', '0'],
    ], { columns: 40, rows: 16 });
    const screen = stdout.slice(stdout.indexOf('Selected task'), stdout.indexOf('Enter for details'));
    assert.match(screen, /Goal +Draft a release note for v2[.]3/);
    assert.match(screen, /Prompt +Held before dispatch/);
    assert.match(screen, saved ? /Save +Last turn saved locally/ : /Save +Requested, unconfirmed/);
    assert.match(screen, /Unconfirmed +review \/ submit/);
    assert.match(screen, /Next +Verify before retrying/);
    assert.doesNotMatch(stdout, /Send again|Resume this task/);
  }
});

test('the picker filters across pages by goal or ID and still requires an explicit choice', async t => {
  const root = mkdtempSync(join(tmpdir(), 'soft landing find '));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const cwd = realpathSync.native(root);
  for (let i = 1; i <= 30; i++) {
    const store = new RunStore(cwd, 'task-' + i);
    store.save({
      cwd, status: 'paused', goal: i <= 2 ? 'Release [R18]' : 'Checkout tests',
      updatedAt: new Date(Date.UTC(2026, 0, i)).toISOString(),
      checkpoint: { nextStep: i === 1 ? 'Verify receipt' : 'Private step' },
    });
    if (i === 30) writeFileSync(join(store.dir, 'state.json'), '{');
  }
  const ask = answer => ['Task number', answer];
  for (const cli of [true, false]) {
    const options = cli ? { columns: 40, rows: 24, entry: join(menu, '..', 'cli.js'), args: ['status', '--pick'] }
      : { columns: 80, rows: 24 };
    const { stdout, stderr } = await offlineMenu(root, cwd, [
      ...(cli ? [] : [['Choose: ', '4'], ['Project folder', cwd]]),
      ask('n'), ask('/[r18]'), ask('/Private step'), ask('/'), ask('/TASK-9'), ask('/[R18]'), ask('2'),
      ...(cli ? [] : [[resumePrompt, 'n']]),
    ], options);
    const pages = stdout.split('Task number');
    assert.match(pages[0], /\/text/);
    assert.match(pages[2], /task-2[\s\S]*task-1/);
    assert.doesNotMatch(pages[2], /Checkout tests/);
    assert.match(pages[2], /unreadable save may be newer/i);
    assert.match(pages[3], /No matches/);
    assert.match(pages[4], /1–8 of 30|1–7 of 30/);
    assert.match(pages[5], /task-9/);
    assert.match(pages.at(-1), /Verify receipt/);
    assert.doesNotMatch(stdout, /Private step/);
    assert.equal(stderr, '');
  }
});

test('find saved paths across identical goals without searching notes, contents or moved saves', async t => {
  const root = mkdtempSync(join(tmpdir(), 'soft-landing-path-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const cwd = realpathSync.native(root);
  const { call } = checkpointTools(cwd);
  writeFileSync(join(cwd, 'index.js'), 'hidden-content');
  const ids = [];
  for (let i = 0; i < 12; i++) {
    const { id } = JSON.parse(call('save_checkpoint', {
      goal: 'Fix the checkout', files: ['index.js', i < 3 ? 'src/tax.js' : 'cart.js'],
      completed: ['hidden-note'], nextStep: 'Check totals',
    }));
    ids.push(id);
    const store = new RunStore(cwd, id);
    const state = store.load();
    state.checkpoint.at = new Date(Date.UTC(2026, 0, i + 1)).toISOString();
    if (i === 2) state.cwd = join(cwd, 'other');
    writeFileSync(join(store.dir, 'state.json'), i === 11 ? '{' : JSON.stringify(state));
  }
  for (const cli of [true, false]) {
    const options = cli ? { columns: 40, rows: 60, entry: join(menu, '..', 'cli.js'), args: ['status', '--pick'] }
      : { columns: 80, rows: 60 };
    const { stdout } = await offlineMenu(root, cwd, [
      ...(cli ? [] : [['Choose: ', '4'], ['Project folder', cwd]]),
      ...['/hidden-note', '/hidden-content', '/TAX.js', '/src/tax.js', '2'].map(answer => ['Task number', answer]),
      ...(cli ? [] : [['Press Enter to return', '']]),
    ], options);
    const pages = stdout.split('Task number');
    assert.equal(pages.length, 6);
    assert.match(pages[0], /goal, ID, file/);
    assert.match(pages[1], /No matches/);
    assert.match(pages[2], /No matches/);
    for (const page of pages.slice(3, 5)) {
      assert.equal((page.match(/Fix the checkout/g) || []).length, 2, page);
      assert.ok(page.includes(ids[0].slice(-8)) && page.includes(ids[1].slice(-8)));
      assert.match(page, /unreadable save may be newer/i);
      assert.match(page, /Some saved paths were not searched/);
      assert.doesNotMatch(page, /Check totals/);
    }
    assert.ok(pages.at(-1).includes(ids[0]), pages.at(-1));
  }
});

test('the picker skips unsafe path metadata but still finds later project files', async t => {
  const root = mkdtempSync(join(tmpdir(), 'soft-landing-relative-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const cwd = realpathSync.native(root);
  const files = ['/outside/a', '../outside/b', 'src\\..\\outside\\c', 'C:\\outside\\d',
    '\\\\server\\outside\\e', 'C:outside', 'src/local.js'];
  new RunStore(cwd, 'task-one').save({ cwd, status: 'paused', goal: 'Check totals', checkpoint: { files } });
  const { stdout } = await offlineMenu(root, cwd, [
    ['Task number', '/outside'], ['Task number', '/local.js'], ['Task number', '0'],
  ], { entry: join(menu, '..', 'cli.js'), args: ['status', '--pick'], columns: 80, rows: 24 });
  const pages = stdout.split('Task number');
  assert.match(pages[1], /No matches/);
  assert.match(pages[1], /Some saved paths were not searched/);
  assert.match(pages[2], /Check totals/);
});

test('an interrupted submission stays visible ahead of older unconfirmed tools', async t => {
  const root = mkdtempSync(join(tmpdir(), 'soft-landing-interrupted-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const cwd = realpathSync.native(root);
  const store = new RunStore(cwd, 'review');
  const tools = {};
  for (let i = 0; i < 9; i++) {
    tools['old-' + i] = { type: 'commandExecution', turnId: 'prior', status: 'outcome-unknown',
      command: 'old command ' + i + ' ' + 'x'.repeat(2000) };
  }
  tools.submit = { type: 'mcpToolCall', status: 'outcome-unknown', target: 'review / submit', turnId: 'latest' };
  store.save({ cwd, status: 'interrupted', lastTurnId: 'latest', goal: 'Request review', tools,
    checkpoint: { source: 'agent', nextStep: 'Submit the draft' } });
  const before = store.load();
  for (const cli of [true, false]) {
    const { stdout } = await offlineMenu(root, cwd, [
      ...(cli ? [] : [['Choose: ', '4'], ['Project folder', cwd]]),
      ['Task number', '1'], ['Enter for details', '0'],
    ], { columns: 40, rows: 16, ...(cli && { entry: join(menu, '..', 'cli.js'), args: ['status', '--pick'] }) });
    const screen = stdout.slice(stdout.indexOf('Selected task'), stdout.indexOf('Enter for details'));
    assert.match(screen, /Unconfirmed +review \/ submit/);
    assert.match(screen, /Next +Verify before retrying/);
    assert.doesNotMatch(stdout, /Submit the draft|Resume this task/);
  }
  assert.deepEqual(store.load(), before);
});

for (const [columns, rows] of [[40, 16], [80, 24]]) {
  test(`desktop shows save restrictions before cancelling details at ${columns} columns`, async t => {
    const warnings = ['', 'Same goal: compare saves.', 'Offline only: open original folder.', 'Offline only: cannot share notes.'];
    const observed = [];
    for (const index of warnings.keys()) {
      const { stdout } = await selectRun(t, cwd => {
        for (let i = 0; i < 4; i++) {
          const id = 'portable-1cbd091d-3714-45f6-b510-5d2fd2b1998' + i;
          const goal = i < 2 ? 'Review the draft' : 'Review appendix ' + i;
          new RunStore(cwd, id).save({ id, cwd: i === 2 ? join(cwd, 'original') : cwd,
            status: 'saved', kind: 'portable', goal, checkpoint: { source: 'portable', files: [], goal,
              at: new Date(Date.UTC(2026, 0, 4 - i)).toISOString(),
              completed: ['Draft ready', 'Long details '.repeat(100)], nextStep: i === 3 ? '' : 'Check the draft.' } });
        }
      }, false, '', (root, cwd, steps) => offlineMenu(root, cwd, [
        ...steps.slice(0, 2), ['Task number', String(index + 1)], ['Enter for details', '0'],
      ], { columns, rows }));
      const screen = stdout.slice(stdout.indexOf('Selected save'), stdout.indexOf('Enter for details'));
      assert.ok(screen.includes('5d2fd2b1998' + index), screen);
      observed.push(warnings.slice(1).filter(w => screen.includes(w)).join());
      assert.doesNotMatch(stdout, /Long details|Copy to a chat/);
    }
    assert.deepEqual(observed, warnings);
  });
}

for (const cli of [true, false]) {
  test(`${cli ? 'status --pick' : 'desktop'} refreshes the chosen portable save after the overview`, async t => {
    const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'soft-landing-refresh-')));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    for (const change of ['broken', 'both', 'file', 'newer', 'none', 'cancel', 'archive', 'replace', 'folder']) {
      const cwd = join(root, change);
      mkdirSync(cwd);
      const draft = join(cwd, 'draft.md');
      writeFileSync(draft, 'original');
      const { call } = checkpointTools(cwd);
      const save = note => JSON.parse(call('save_checkpoint', {
        goal: 'Review the draft', files: ['draft.md'], completed: [note, 'Details '.repeat(150)], nextStep: 'Check receipt.',
        uncertain: ['Email delivery'],
      })).id;
      const id = save('Original notes');
      const dir = new RunStore(cwd, id).dir;
      const invalid = ['archive', 'replace', 'folder'].includes(change);
      const handoff = !invalid && change !== 'cancel';
      const snapshot = () => readdirSync(cwd, { recursive: true, withFileTypes: true })
        .filter(e => e.isFile()).map(e => [join(e.parentPath, e.name), readFileSync(join(e.parentPath, e.name))])
        .sort(([a], [b]) => a.localeCompare(b));
      let expected;
      const mutate = () => {
        if (change === 'file') writeFileSync(draft, 'changed');
        if (change === 'broken' || change === 'both') {
          const neighbor = new RunStore(cwd, save('Unreadable notes'));
          writeFileSync(join(neighbor.dir, 'state.json'), '{');
        }
        if (change === 'newer' || change === 'both') save('Replacement notes');
        if (change === 'archive') renameSync(dir, join(root, 'archived'));
        if (change === 'replace') {
          const file = join(dir, 'state.json');
          writeFileSync(file, readFileSync(file, 'utf8').replace('Original notes', 'Replacement notes'));
        }
        if (change === 'folder') {
          const old = join(root, 'old');
          renameSync(cwd, old);
          cpSync(old, cwd, { recursive: true });
        }
        expected = snapshot();
      };
      const { stdout, stderr } = await offlineMenu(root, root, [
        ...(cli ? [] : [['Choose: ', '4'], ['Project folder', cwd]]),
        ['Task number', '1'], ['Enter for details', change === 'cancel' ? '0' : '', mutate],
        ...(!cli && handoff ? [['Press Enter to return', '']] : []),
      ], { columns: 40, rows: 16, ...(cli && { entry: join(menu, '..', 'cli.js'),
        args: ['status', '--pick', '--cwd', cwd], expectedCode: invalid ? 1 : 0 }) });
      assert.deepEqual(snapshot(), expected, change);
      const details = stdout.split('Enter for details')[1];
      assert.doesNotMatch(details, /Replacement notes/);
      if (!handoff) {
        assert.doesNotMatch(details, /Saved notes|Copy to a chat|review_checkpoint/);
        if (invalid) assert.match(stderr, /changed or is unavailable/i);
        continue;
      }
      assert.match(details, change === 'file' ? /Changed +draft.md/ : /Unchanged +draft.md/);
      if (change === 'newer') assert.match(details, /same goal/);
      assert.ok(details.split('Copy to a chat')[1]?.includes(id));
      const end = details.split('Press Enter to return to the menu: ')[0] + (cli ? '' : 'Press Enter to return to the menu: ');
      const screen = end.split('\n').flatMap(line => line.match(/.{1,40}/g) || ['']).slice(-16).join('');
      assert.match(screen, /Review the draft.*Email delivery.*Verify before retrying/);
      assert.ok(screen.includes(id), screen);
      assert.equal(/same goal/i.test(screen), change === 'newer' || change === 'both', screen);
      assert.equal(/not check every save|check incomplete/i.test(screen), change === 'broken' || change === 'both', screen);
      if (change === 'file') assert.match(screen, /draft.md/);
    }
  });
}

test('failed desktop doctor points to offline review at 40 columns', async t => {
  const root = mkdtempSync(join(tmpdir(), 'soft-landing-doctor-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const cwd = realpathSync.native(root);
  checkpointTools(cwd).call('save_checkpoint', { goal: 'Review draft', nextStep: 'Check receipt' });
  const { stdout } = await offlineMenu(root, cwd, [
    ['Choose: ', '1'], ['Choose: ', '4'], ['Project folder', cwd], ['Task number', '1'],
    ['Press Enter to return to the menu', ''],
  ], { columns: 40, rows: 16 });
  assert.match(stdout, /Set CODEX_BIN.*\nOffline review: choose 4\./);
  assert.doesNotMatch(stdout, /no-codex.exe/);
  assert.match(stdout, /Check receipt/);
  assert.equal(existsSync(join(cwd, 'unexpected-spawn')), false);
});

test('menu withholds MCP settings if another checkpoint replaces the preview during agent selection', async t => {
  const root = mkdtempSync(join(tmpdir(), 'soft landing stale share '));
  t.after(() => rmSync(root, { force: true, recursive: true }));
  const cwd = join(realpathSync.native(root), 'project');
  mkdirSync(cwd);
  const store = new RunStore(cwd, 'example');
  const save = goal => store.checkpoint({ source: 'agent', goal, nextStep: 'Check the receipt.', files: [] },
    { cwd, status: 'paused', goal: 'Review draft' });
  save('First draft');
  const { stdout, stderr } = await offlineMenu(root, cwd, [
    ['Choose: ', '4'], ['Project folder (paste its full path): ', cwd], ['Task number', '1'],
    [resumePrompt, 's'], ['Agent (', '1', () => save('Private replacement')],
  ]);
  assert.match(stdout, /Offline preview\.[\s\S]*First draft/);
  assert.match(stderr, /shared save changed.*preview it again/i);
  assert.doesNotMatch(stdout + stderr, /Private replacement|--share|Copy into/);
});
