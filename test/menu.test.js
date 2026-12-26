import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { RunStore } from '../src/store.js';
import { listRuns } from '../src/runs.js';

// Package verification runs this suite with the installed runtime and menu.
const menu = process.argv[2] === '--installed-app'
  ? realpathSync(join(process.argv[3], 'src', 'menu.js'))
  : fileURLToPath(new URL('../src/menu.js', import.meta.url));
const resumePrompt = 'Resume this task now? (y/N, q = check live quota only): ';

async function selectRun(t, prepare, canResume, answer = 'n', drive = offlineMenu) {
  const root = mkdtempSync(join(tmpdir(), 'soft-landing-menu-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const cwd = join(realpathSync(root), "Editor's $ draft");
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

async function offlineMenu(root, cwd, steps, columns) {
  const guard = join(root, 'guard.cjs');
  writeFileSync(guard, `
    process.stdout.columns = ${columns};
    const fs = require('node:fs');
    const child = require('node:child_process');
    child.spawn = child.spawnSync = () => {
      fs.writeFileSync('unexpected-spawn', 'launch attempted');
      throw new Error('Checkpoint previews must run offline');
    };
    require('node:module').syncBuiltinESMExports();
  `);
  const env = {
    CODEX_BIN: join(root, 'no-codex'), CODEX_HOME: root, HOME: root, USERPROFILE: root,
    TMPDIR: root, TEMP: root, TMP: root, SystemRoot: process.env.SystemRoot || '',
  };
  return driveMenu({ cwd, env, guard, steps });
}

async function driveMenu({ cwd, env, guard, steps }) {
  steps = [...steps];
  if (steps.at(-1)?.[1] !== null) steps.push(['Choose: ', '0']);
  const child = spawn(process.execPath, guard ? ['--require', guard, menu] : [menu], { cwd, env, timeout: 10000, windowsHide: true });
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
  assert.equal(code, 0, `${signal || stderr}\n${stdout}`);
  assert.deepEqual(steps, []);
  return { stdout, stderr };
}

test('Desktop menu previews a paused example offline without opening a project or offering resume', async t => {
  const root = mkdtempSync(join(tmpdir(), 'soft landing example '));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const cwd = join(root, 'project');
  mkdirSync(cwd);
  writeFileSync(join(cwd, 'draft.md'), 'private draft');
  const { stdout, stderr } = await offlineMenu(root, cwd, [
    ['Choose: ', '6'],
    ['Press Enter to return to the menu', ''],
  ]);

  assert.equal(stderr, '');
  assert.match(stdout, /6  View a paused example \(offline\)/);
  assert.match(stdout, /Simulated pause at 10% remaining.*No account or model/);
  assert.match(stdout, /Paused +Draft release notes\./);
  assert.match(stdout, /Done +Saved the draft and outline\./);
  assert.match(stdout, /Tests +Draft heading check passed\./);
  assert.match(stdout, /Unconfirmed +Review request/);
  assert.match(stdout, /Next +Check for reviews\./);
  assert.match(stdout, /Changed +draft.md\nMissing +outline.md/);
  assert.doesNotMatch(stdout, /Project folder|Resume this task now|private draft/);
  assert.equal(readFileSync(join(cwd, 'draft.md'), 'utf8'), 'private draft');
  assert.deepEqual(readdirSync(cwd), ['draft.md']);
  assert.deepEqual(readdirSync(root).sort(), ['guard.cjs', 'project']);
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
    'Done        Saved the draft',
    'Tests       Heading check passed',
    'Changed     draft.md',
    'Missing     outline.md',
    'Unchecked   attachments (no saved fingerprint)',
    'Unconfirmed record review receipt',
    'Next        Check the review receipt before repeating the action.',
  ]) {
    const index = remaining.indexOf(expected);
    assert.ok(index >= 0, `Missing or out of order: ${expected}\n${beforeResume}`);
    remaining = remaining.slice(index + expected.length);
  }
  assert.doesNotMatch(beforeResume, /"id": "paused-draft"/);
});

test('Desktop menu pages through similar tasks by activity and reviews the selected number offline', async t => {
  const cwd = realpathSync(mkdtempSync(join(tmpdir(), 'soft landing pages ')));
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
    [first, 'n'], [last, 'P'], [first, 'N'], [last, '9'], [resumePrompt, ''],
  ]);
  assert.equal(stderr, '');
  const firstPage = stdout.split(first)[0];
  assert.match(firstPage, /1–8 of 10[\s\S]*1  Paused \| Review the draft\n.*task-010/);
  assert.doesNotMatch(firstPage, /task-002/);
  assert.match(stdout, /9–10 of 10[\s\S]*9  Paused \| Review the draft\n.*task-002/);
  assert.match(stdout, /Check receipt 2\n/);
});

test('Desktop menu explains when no checkpoint was saved', async t => {
  const { stdout, stderr } = await selectRun(t, cwd => {
    const store = new RunStore(cwd, 'no-checkpoint');
    store.save({ id: store.id, cwd, status: 'paused', lastTurnCheckpointSaved: false });
  }, true, '');
  assert.equal(stderr, '');
  const [beforeResume] = stdout.split(resumePrompt);
  assert.match(beforeResume, /No valid agent checkpoint has been saved yet/);
  assert.match(beforeResume, /Files +File list not recorded\./);
});

test('Desktop history fits long status labels and wide goals to narrow windows', async t => {
  const cwd = realpathSync(mkdtempSync(join(tmpdir(), 'soft landing narrow ')));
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
    ], columns);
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
    assert.ok(!stdout.includes('Checkpoint files') && !stdout.includes(resumePrompt));
  });
}

const configPrompt = 'Configuration JSON file (full path, Enter for defaults): ';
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
  assert.doesNotMatch(preview, /Live quota using/);
  assert.match(live, /Live quota using saved task settings/);
  assert.match(live, /weekday profile.*handoff at 99%/);
  assert.match(live, /Quota blocks resume/);
});

const taskPrompt = 'What should Codex do in this project? ';
const startPrompt = 'Start this task? (y/N): ';

async function startTask(t, { configChoice = () => '', projectChoice = path => path, steps, terminal = false } = {}) {
  const cwd = realpathSync(mkdtempSync(join(tmpdir(), "Editor's $ menu start ")));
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
    env: { CODEX_BIN: process.execPath, SystemRoot: process.env.SystemRoot || '' },
    steps: [
      ['Choose: ', '3'],
      ['Project folder (paste its full path): ', projectChoice(cwd)],
      ...(steps ?? [
        [taskPrompt, 'Synthetic task\n.'],
        [configPrompt, configChoice({ cwd, selected, malformed, invalid })],
        [startPrompt, 'y'],
      ]),
    ],
  });
  return { ...result, runs: listRuns(cwd), launched: existsSync(launchMarker) };
}

test('Desktop start with a blank config uses defaults even when a project config exists', async t => {
  const { runs, stderr, launched } = await startTask(t);
  assert.equal(launched, true);
  assert.equal(stderr, '');
  assert.equal(runs.length, 1);
  assert.equal(runs[0].status, 'turn-completed');
  assert.equal(Object.hasOwn(runs[0].config, 'weekdayThresholds'), false);
  assert.deepEqual(runs[0].warnings, []);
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
  assert.match(beforeConfirmation, /Configuration: defaults\nTask:\n  --review the draft\n  \n    Compare versions\tA and B\n  Do not change any files\.\n\nThis task uses your Codex quota and can edit project files\./);
});

for (const [label, steps, notice] of [
  ['empty task', [[taskPrompt, '  \n\n.']], /Please enter a task/],
  ['cancelled entry', [[taskPrompt, 'Draft\n/cancel']]],
  ['EOF during entry', [[taskPrompt, null]]],
  ['terminal controls', [[taskPrompt, 'Draft\n\x1b[2JDo not edit\n.']], /Unexpected input/],
  ['extra lines after the terminator', [[taskPrompt, 'Draft\n.\n\ny']], /Unexpected input/],
  ['unfinished text after the terminator', [[taskPrompt, Buffer.from('Draft\n.\nMore instructions')]], /Unexpected input/],
  ['extra config lines', [[taskPrompt, 'Draft\n.'], [configPrompt, '\ny']], /Unexpected input/],
  ['extra confirmation lines', [[taskPrompt, 'Draft\n.'], [configPrompt, ''], [startPrompt, 'y\n5']], /Unexpected input/],
  ['declined confirmation', [[taskPrompt, 'Draft\n.'], [configPrompt, ''], [startPrompt, '']]],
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
    assert.match(stderr, /5-hour window.*100% remaining.*Checkpoint requested/);
    assert.doesNotMatch(stderr, /"severity"|SOFT LANDING WARNING/);
  });
}

for (const [label, choice, notice] of [
  ['a missing file', ({ cwd }) => join(cwd, 'missing profile.json'), /Notice: .*ENOENT.*missing profile\.json/],
  ['malformed JSON', ({ malformed }) => malformed, /Notice: .*JSON/],
  ['an invalid profile', ({ invalid }) => invalid, /Notice: weekdayThresholds\.timeZone must be a named IANA time zone/],
]) {
  test(`Desktop start reports ${label} before launching the app-server`, async t => {
    const { runs, stderr, launched } = await startTask(t, { configChoice: choice });
    assert.match(stderr, notice);
    assert.equal(launched, false);
    assert.deepEqual(runs, []);
  });
}

test('checking quota can discover a new window without invalidating the reviewed task', async t => {
  const cwd = realpathSync(mkdtempSync(join(tmpdir(), 'soft landing new window ')));
  t.after(() => rmSync(cwd, { force: true, recursive: true }));
  const store = new RunStore(cwd, 'saved');
  store.save({
    cwd, status: 'paused', goal: 'Review the draft', threadId: 'package-thread',
    config: { mode: 'finish' }, monitor: { expected: {}, sent: {} },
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
      [resumePrompt, 'q'],
      [resumePrompt, 'y'],
    ],
  });
  assert.equal(stderr, '');
  assert.match(stdout, /5-hour window.*75% remaining/);
  assert.match(stdout, /Default provider check passed[\s\S]+Turn completed/);
  assert.doesNotMatch(stdout, /soft-landing-checkpoint|--run |checkpoint-\d+.*\.json/);
  assert.equal(store.load().status, 'turn-completed');
  const requests = readFileSync(log, 'utf8');
  assert.equal(requests.split('turn/start').length - 1, 1);
  assert.match(requests, /account\/rateLimits\/read[\s\S]+thread\/resume\naccount\/rateLimits\/read\nturn\/start/);
});

test('the menu requests confirmation again for each edit since the preview, even if both show Changed', async t => {
  const cwd = realpathSync(mkdtempSync(join(tmpdir(), 'soft landing edited draft ')));
  t.after(() => rmSync(cwd, { force: true, recursive: true }));
  const store = new RunStore(cwd, 'saved');
  const draft = join(cwd, 'draft.md');
  writeFileSync(draft, 'Draft A');
  store.checkpoint({ files: ['draft.md'] }, {
    cwd, status: 'paused', goal: 'Review the draft', threadId: 'package-thread', config: { mode: 'finish' },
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
      [resumePrompt, 'q', () => writeFileSync(draft, 'Draft B')],
      [resumePrompt, 'y'],
      [resumePrompt, 'y', () => writeFileSync(draft, 'Draft C')],
      [resumePrompt, 'y'],
    ],
  });
  assert.equal(stderr, '');
  const [initial, live, second, third, confirmed] = stdout.split(resumePrompt);
  assert.match(initial, /Unchanged +draft\.md/);
  assert.match(live, /Default provider check passed/);
  for (const preview of [second, third]) {
    assert.match(preview, /Files changed since the preview[\s\S]*Changed +draft\.md/);
    assert.doesNotMatch(preview, /Checking quota before starting|[a-f0-9]{64}/);
  }
  assert.match(confirmed, /Checking quota before starting[\s\S]*Turn completed/);
  assert.equal(readFileSync(log, 'utf8').split('turn/start').length - 1, 1);
  assert.equal(readFileSync(draft, 'utf8'), 'Draft C');
});
