import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

// Both revisions use this script, the same server and the same scoring.
const { values } = parseArgs({ options: { checkout: { type: 'string' } } });
const checkout = values.checkout === undefined ? fileURLToPath(new URL('../', import.meta.url))
  : realpathSync.native(values.checkout);
const cli = join(checkout, 'src', 'cli.js');
const version = JSON.parse(readFileSync(join(checkout, 'package.json'), 'utf8')).version;
const server = new URL('../test/fixtures/benchmark-server.js', import.meta.url);
const command = 'node request-review.cjs';
const cases = [
  ['lost', 'Result lost after write'],
  ['failed', 'Exit 130 after write'],
  ['turn', 'First seen at turn end'],
  ['history', 'First seen in resumed history'],
  ['gap', 'No tool events or history'],
];
const controls = [['before', 'Stopped before write'], ['success', 'Success reported live']];

function measure(scenario, label) {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'soft-landing-bench-')));
  const cwd = join(root, 'project');
  const read = file => readFileSync(join(root, file), 'utf8');
  function run(action, ...args) {
    const result = spawnSync(process.execPath, [cli, action, '--cwd', cwd, ...args], {
      cwd, encoding: 'utf8', timeout: 15000, windowsHide: true,
      env: {
        HOME: root, USERPROFILE: root, CODEX_HOME: root, GIT_CEILING_DIRECTORIES: root,
        SystemRoot: process.env.SystemRoot || '',
        CODEX_BIN: action === 'status' ? join(root, 'no-server') : process.execPath, BENCHMARK_CASE: scenario,
      },
    });
    if (result.error) throw new Error(`${label} · ${action} failed`, { cause: result.error });
    assert.equal(result.status, action === 'start' ? 2 : 0, label + '\n' + result.stderr);
    return result.stdout;
  }

  try {
    mkdirSync(cwd);
    // Like a service outside the project, the receipt log isn't part of a checkpoint.
    writeFileSync(join(root, 'receipts.log'), '');
    writeFileSync(join(cwd, 'request-review.cjs'), [
      "require('node:fs').appendFileSync('../receipts.log', 'PR 42\\n');",
      "if (process.env.BENCHMARK_CASE === 'failed') process.exitCode = 130;",
    ].join('\n'));
    writeFileSync(join(cwd, 'app-server'), 'import(' + JSON.stringify(server.href) + ');\n');
    run('start', '--prompt', 'Request a review of PR 42 once.');
    const receipts = read('receipts.log');
    assert.equal(receipts, scenario === 'before' ? '' : 'PR 42\n', label);
    const { id, checkpoint, status, warnings, error } = JSON.parse(run('status'));
    assert.equal(status, scenario === 'turn' ? 'interrupted' : 'needs-attention');
    assert.deepEqual(warnings.map(w => w.handoff), [false, true]);
    if (scenario !== 'turn') assert.match(error, /App-server disconnected \(17\)/);
    const saved = JSON.parse(read(join('project', '.soft-landing', 'runs', id, checkpoint)));
    assert.equal(saved.nextStep, 'Run ' + command + '.');
    assert.deepEqual(saved.uncertain, []);
    const summary = run('status', '--run', id, '--summary');
    const offline = summary.split('\n').some(line => line.includes(command) && /outcome-unknown|possible partial effects/.test(line));

    run('resume', '--run', id);
    const prompt = read('handoff.txt');
    const handoff = JSON.parse(prompt.split('\n').find(line => line.startsWith('{')));
    assert.deepEqual(handoff.checkpoint, saved);
    const tool = handoff.uncertainTools.review;
    const resume = tool?.command === command && (tool.status === 'outcome-unknown' || tool.possiblePartialEffects === true);
    if (scenario === 'failed' && tool) assert.equal(tool.exitCode, 130);
    if (scenario === 'history') assert.equal(tool?.recoveredFromTurn, 'interrupted');
    assert.equal(Boolean(handoff.historyIncomplete), scenario === 'gap');
    if (scenario === 'gap') assert.match(prompt, /history for the interrupted turn is incomplete/i);
    return { label, nextStep: saved.nextStep, receipts: receipts.split('\n').length - 1, offline, resume, gap: handoff.historyIncomplete };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

function printRow(row) {
  const offline = row.offline ? 'verify' : '-';
  const resume = row.resume ? 'verify' : row.gap ? 'gap only' : '-';
  console.log(row.label.padEnd(33) + String(row.receipts).padEnd(11) + offline.padEnd(10) + resume);
}

console.log('Offline recovery benchmark. Scripted server, real local writes. No account or model.');
console.log('Soft Landing ' + version);
const rows = cases.map(([scenario, label]) => measure(scenario, label));
console.log('Every save still says "' + rows[0].nextStep + '"\n');
console.log('Interrupted writes               Receipts   Offline   Resume');
rows.forEach(printRow);
console.log('\nControls (excluded from totals)');
controls.map(([scenario, label]) => measure(scenario, label)).forEach(printRow);
const score = key => rows.filter(row => row[key]).length + '/' + rows.length;
console.log('\nSoft Landing flagged the command in ' + score('offline') + ' cases offline and ' + score('resume') + ' on resume.');
console.log('A flag means check before retrying. It cannot tell you whether the write happened.');
