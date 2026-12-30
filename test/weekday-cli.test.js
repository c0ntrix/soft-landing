import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, realpathSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { RunStore } from '#app/store.js';

const cli = fileURLToPath(new URL('../src/cli.js', import.meta.url));

const monday = Date.parse('2026-12-28T22:59:59Z');
const resetsAt = monday / 1000 + 3600;
const quota = { rateLimits: {
  primary: { usedPercent: 0, windowDurationMins: 10080, resetsAt: resetsAt + 50000 },
  secondary: { usedPercent: 75, windowDurationMins: 300, resetsAt },
} };

function fixture(t, finalRead) {
  const cwd = mkdtempSync(join(tmpdir(), 'soft-landing-weekday-'));
  t.after(() => rmSync(cwd, { force: true, recursive: true }));
  // Keep the extensionless server in CommonJS even with a project-local TMPDIR.
  writeFileSync(join(cwd, 'package.json'), '{"type":"commonjs"}');
  const config = join(cwd, 'profile.json');
  writeFileSync(config, JSON.stringify({
    weekdayThresholds: { timeZone: 'Europe/Berlin', days: {
      mon: { warningRemaining: 35, handoffRemaining: 25 },
    } },
  }));
  const clock = join(cwd, 'clock.cjs');
  writeFileSync(clock, 'Date.now = () => Number(process.env.SOFT_LANDING_TEST_NOW);\n');
  const setQuota = value => writeFileSync(join(cwd, 'quota.json'), JSON.stringify(value));
  setQuota(quota);
  // Node as CODEX_BIN runs this local script for the CLI's literal app-server argument.
  writeFileSync(join(cwd, 'app-server'), `
    const { appendFileSync, readFileSync } = require('node:fs');
    const { createInterface } = require('node:readline');
    let reads = 0;
    let pendingTurn;
    const complete = id => send({ method: 'turn/completed', params: { threadId: 'synthetic', turn: { id, status: 'completed' } } });
    const finalRead = ${JSON.stringify(finalRead)};
    const send = msg => process.stdout.write(JSON.stringify(msg) + '\\n');
    createInterface({ input: process.stdin }).on('line', line => {
      const { id, method, params } = JSON.parse(line);
      appendFileSync('requests.log', method + '\\n');
      const reply = result => send({ id, result });
      if (method === 'initialize') reply({ userAgent: 'codex_soft_landing/0.180.0 (fixture)', codexHome: process.env.CODEX_HOME });
      else if (method === 'account/read') reply({ account: { type: 'chatgpt' } });
      else if (method === 'account/rateLimits/read') {
        if (params?.excludeResetCreditDetails) {
          appendFileSync('preview.log', JSON.stringify(process.argv.slice(2)) + '\\n');
        }
        appendFileSync('scopes.log', (params?.threadId || 'default') + '\\n');
        if (finalRead?.scoped && params?.threadId === 'synthetic') send({ id, ...finalRead.scoped });
        else if (finalRead?.update && ++reads === (finalRead.read || 2)) {
          send({ method: 'account/rateLimits/updated', params: finalRead.update });
          reply(finalRead.response);
        } else reply(JSON.parse(readFileSync('quota.json', 'utf8')));
      }
      else if (method === 'thread/start' || method === 'thread/resume') reply({ thread: { id: 'synthetic', status: { type: 'idle' } } });
      else if (method === 'turn/start') {
        const turnId = require('node:crypto').randomUUID();
        reply({ turn: { id: turnId } });
        if (process.env.COMPLETE_ON_STEER) pendingTurn = turnId;
        else complete(turnId);
      } else if (method === 'turn/steer') {
        if (pendingTurn) {
          complete(pendingTurn);
          pendingTurn = undefined;
        }
        reply({ turnId: params.expectedTurnId });
      }
    });
  `);

  const env = {};
  function run(now, command, ...args) {
    const result = spawnSync(process.execPath, ['--require', clock, cli, command, '--cwd', cwd, ...args], {
      cwd, env: { CODEX_BIN: process.execPath, SOFT_LANDING_TEST_NOW: String(now), ...env },
      encoding: 'utf8', windowsHide: true, timeout: 10000,
    });
    assert.ifError(result.error);
    return result;
  }

  const requests = () => readFileSync(join(cwd, 'requests.log'), 'utf8');
  return { cwd: realpathSync(cwd), run, config, setQuota, requests, env };
}

test('limits --plugin uses the same profile file and environment override as the hook', t => {
  const { cwd, run, env, config, requests } = fixture(t);
  env.CODEX_HOME = cwd;
  const profile = join(cwd, 'soft-landing.json');
  const check = (...args) => run(monday, 'limits', '--plugin', ...args);
  writeFileSync(profile, readFileSync(config));
  assert.equal(run(monday, 'limits').status, 0);
  const paused = check();
  assert.equal(paused.status, 2, paused.stderr);
  assert.deepEqual(JSON.parse(readFileSync(join(cwd, 'preview.log'), 'utf8')), [
    '--listen', 'stdio://', '--disable', 'plugins', '--disable', 'hooks', '--disable', 'apps',
  ]);
  assert.match(paused.stdout, /5h thresholds.*35%.*25%/);
  env.SOFT_LANDING_THRESHOLDS = '40/30';
  assert.equal(check().status, 2);
  env.SOFT_LANDING_THRESHOLDS = '15/5';
  const open = check();
  assert.equal(open.status, 0, open.stderr);
  assert.match(open.stdout, /plugin thresholds.*15%.*5%/);
  assert.equal(run(monday, 'limits').status, 0);
  const before = requests();
  delete env.SOFT_LANDING_THRESHOLDS;
  writeFileSync(profile, 'private broken JSON');
  const invalid = check();
  assert.equal(invalid.status, 1);
  assert.match(invalid.stderr, /thresholds/);
  assert.doesNotMatch(invalid.stderr, /private/);
  for (const pair of [['--run', 'abc'], ['--config', config], ['--thresholds', '30/15']]) {
    assert.match(check(...pair).stderr, /--plugin on its own/);
  }
  assert.equal(requests(), before);
});

test('limits --plugin separates missing data from the action a trusted plugin would take', t => {
  const { cwd, run, env, setQuota } = fixture(t);
  env.CODEX_HOME = cwd;
  for (const [data, status, message] of [
    [{ rateLimits: { spendControlReached: true } }, 2, /Hold the prompt/],
    [{ rateLimits: { rateLimitReachedType: 'primary' } }, 2, /Hold the prompt/],
    [{ ordinaryUsageAllowed: false }, 2, /Hold the prompt/],
    [{}, 1, /No automatic pause/],
    [{ rateLimitsByLimitId: { unknown: {}, some: quota.rateLimits } }, 1, /No automatic pause/],
    [{ rateLimits: { primary: { usedPercent: 82 } } }, 0, /ask Codex to save progress/],
    [quota, 0, /Allow the prompt\./],
  ]) {
    setQuota(data);
    const check = run(monday, 'limits', '--plugin');
    assert.equal(check.status, status, check.stderr);
    assert.match(check.stdout, message);
    assert.match(check.stdout, /If checks are active/);
  }
});

test('the chat-facing plugin preview hides raw pool identifiers, issues and server diagnostics', t => {
  const { cwd, run, env, setQuota } = fixture(t);
  env.CODEX_HOME = cwd;
  const data = { rateLimitsByLimitId: {
    codex: { primary: { usedPercent: 7, windowDurationMins: 300 } },
    'private customer/other': { primary: { usedPercent: 97, windowDurationMins: 300 } },
    'sensitive missing account': {},
  } };
  setQuota(data);
  const held = run(monday, 'limits', '--plugin');
  assert.equal(held.status, 2);
  assert.doesNotMatch(held.stdout + held.stderr, /sensitive|private|customer/);
  assert.match(held.stdout, /Main pool.*93% remaining/);
  assert.match(held.stdout, /Other pool.*3% remaining/);
  assert.match(held.stdout, /incomplete/i);
  assert.match(held.stdout, /Hold the prompt/);
  assert.match(run(monday, 'limits').stdout, /private customer\/other\/primary/);
  setQuota({ rateLimits: {
    limitId: 'private unknown', primary: { usedPercent: 99 }, secondary: { usedPercent: 85 },
    individualLimit: { remainingPercent: 7 },
  } });
  const sparse = run(monday, 'limits', '--plugin');
  assert.match(sparse.stdout, /Primary: 1% remaining/);
  assert.match(sparse.stdout, /Secondary: 15% remaining/);
  assert.match(sparse.stdout, /Individual allowance: 7% remaining/);
  assert.doesNotMatch(sparse.stdout, /private/);
  writeFileSync(join(cwd, 'app-server'), [
    "const input = require('node:readline').createInterface({ input: process.stdin });",
    "input.on('line', line => console.log(JSON.stringify({ id: JSON.parse(line).id,",
    "  error: { code: -1, message: 'sensitive customer rpc error' } })));",
  ].join('\n'));
  const failed = run(monday, 'limits', '--plugin');
  assert.equal(failed.status, 1);
  assert.match(failed.stderr, /could not check/i);
  assert.doesNotMatch(failed.stdout + failed.stderr, /customer|sensitive/);
});

test('the CLI checks custom thresholds before a turn and saves them for resume', t => {
  const { cwd, run, setQuota, requests } = fixture(t);
  const pair = ['--thresholds', '35/25'];
  assert.equal(run(monday, 'limits', '--thresholds', '100/0').status, 0);
  assert.equal(run(monday, 'limits', ...pair).status, 2);
  assert.equal(run(monday, 'start', '--prompt', 'Review the draft', ...pair).status, 1);
  const [{ id }] = JSON.parse(run(monday, 'status', '--json').stdout);
  const { config } = new RunStore(cwd, id).load();
  assert.equal(config.warningRemaining, 35);
  assert.equal(config.handoffRemaining, 25);
  assert.equal(run(monday, 'limits', '--run', id).status, 2);
  assert.equal(run(monday, 'resume', '--run', id).status, 1);
  assert.doesNotMatch(requests(), /thread\/|turn\//);
  setQuota({ rateLimits: { ...quota.rateLimits, secondary: { ...quota.rateLimits.secondary, usedPercent: 50 } } });
  assert.equal(run(monday, 'resume', '--run', id).status, 0);
  assert.equal(requests().split('turn/start').length, 2);
});

test('pause mode consumes no turn at the warning threshold, including on manual resume', t => {
  const { run, setQuota, config, requests } = fixture(t);
  writeFileSync(config, JSON.stringify({ mode: 'pause' }));
  setQuota({ rateLimits: { primary: { ...quota.rateLimits.primary, usedPercent: 90 } } });
  assert.equal(run(monday, 'start', '--config', config, '--prompt', 'Synthetic task').status, 1);
  const { id } = JSON.parse(run(monday, 'status').stdout);
  assert.equal(run(monday, 'limits', '--run', id).status, 2);
  assert.equal(run(monday, 'resume', '--run', id).status, 1);
  assert.match(run(monday, 'status', '--run', id, '--summary').stdout, /Weekly window: 10% remaining/);
  assert.doesNotMatch(requests(), /thread\/|turn\//);
  setQuota({ rateLimits: { primary: { ...quota.rateLimits.primary, usedPercent: 89 } } });
  assert.equal(run(monday, 'resume', '--run', id).status, 0);
  assert.equal(requests().split('\n').filter(method => method === 'turn/start').length, 1);
});

test('CLI starts and resumes with the saved weekday profile and synthetic quota only', t => {
  const { run, config, requests } = fixture(t);
  const started = run(monday, 'start', '--config', config, '--prompt', 'Synthetic task');
  assert.equal(started.status, 1, started.stderr);
  assert.match(started.stderr, /No safe start/);
  const { id } = JSON.parse(run(monday, 'status').stdout);
  rmSync(config);
  const before = requests();
  const summary = run(monday + 1000, 'status', '--run', id, '--summary');
  assert.equal(summary.status, 0, summary.stderr);
  assert.match(summary.stdout, /Saved quota evaluation \(offline\): 2026-12-28T22:59:59.000Z \| data at evaluation: fresh/);
  assert.match(summary.stdout, /5h thresholds \(mon, Europe\/Berlin, weekday profile\) \| warn at 35% \| handoff at 25%/);
  assert.match(summary.stdout, /5h remaining: codex\/secondary: 25%/);
  assert.match(summary.stdout, /5-hour window: 25% remaining \(handoff threshold reached\)/);
  assert.equal(requests(), before);

  const stillBlocked = run(monday, 'resume', '--run', id);
  assert.equal(stillBlocked.status, 1, stillBlocked.stderr);
  assert.match(stillBlocked.stderr, /No safe start/);
  assert.doesNotMatch(requests(), /thread\/|turn\//);

  const resumed = run(monday + 1000, 'resume', '--run', id);
  assert.equal(resumed.status, 0, resumed.stderr);
  assert.match(resumed.stdout, /turn-completed/);
  assert.match(requests(), /thread\/start\naccount\/rateLimits\/read\nturn\/start/);
  const resumedThread = run(monday + 2000, 'resume', '--run', id);
  assert.equal(resumedThread.status, 0, resumedThread.stderr);
  assert.match(requests(), /thread\/resume\naccount\/rateLimits\/read\nturn\/start/);
});

test('live run quota uses the saved profile and known windows without touching the run', t => {
  const { cwd, run, config, requests, setQuota } = fixture(t);
  assert.equal(run(monday, 'start', '--config', config, '--prompt', 'Synthetic task').status, 1);
  const { id } = JSON.parse(run(monday, 'status').stdout);
  rmSync(config);
  assert.equal(run(monday, 'limits').status, 0);
  const dir = join(cwd, '.soft-landing', 'runs', id);
  const files = () => readdirSync(dir).map(name => [name, readFileSync(join(dir, name))]);
  const saved = files();
  const before = requests();
  const live = run(monday, 'limits', '--run', id);
  assert.equal(live.status, 2, live.stdout);
  assert.match(live.stdout, /Live quota.*saved task.*default provider/);
  assert.match(live.stdout, /weekday profile.*handoff at 25%/);
  assert.match(live.stdout, /Quota blocks resume/);
  assert.equal(requests().slice(before.length), 'initialize\ninitialized\naccount/rateLimits/read\n');
  assert.equal(run(monday + 1000, 'limits', '--run', id).status, 0);
  setQuota({ rateLimits: { primary: quota.rateLimits.primary } });
  assert.equal(run(monday + 1000, 'limits', '--run', id).status, 2);
  assert.deepEqual(files(), saved);
  setQuota(quota);
  assert.match(run(monday, 'resume', '--run', id).stderr, /No safe start/);
  assert.doesNotMatch(requests(), /thread\/|turn\//);
});

test('setup and plain quota checks honor exhaustion reported during a read', t => {
  const { run, requests } = fixture(t, {
    read: 1, response: quota,
    update: { rateLimits: { primary: { ...quota.rateLimits.primary, usedPercent: 100 } } },
  });
  const setup = run(monday, 'doctor', '--json');
  assert.equal(setup.status, 0, setup.stderr);
  assert.equal(JSON.parse(setup.stdout).canStart, false);
  const limits = run(monday, 'limits');
  assert.equal(limits.status, 2, limits.stderr);
  assert.match(limits.stdout, /primary: 0% remaining/);
  assert.doesNotMatch(requests(), /thread\/|turn\//);
});

test('retrying a blocked beta 1 task does not require the new configuration format', t => {
  const { cwd, run, setQuota } = fixture(t);
  const store = new RunStore(cwd, 'old');
  store.save({ cwd, status: 'waiting-for-budget', goal: 'test', config: { warningRemaining: 30, handoffRemaining: 15 } });
  setQuota({ rateLimits: { primary: { ...quota.rateLimits.primary, usedPercent: 90 } } });
  assert.equal(run(monday, 'resume', '--run', store.id).status, 1);
  assert.equal(Object.hasOwn(store.load().config, 'weekdayThresholds'), false);
  assert.equal(store.load().config.handoffRemaining, 15);
});

test('a pause profile reports the threshold that actually blocks a new turn', t => {
  const { run, config } = fixture(t);
  const profile = JSON.parse(readFileSync(config, 'utf8'));
  writeFileSync(config, JSON.stringify({ ...profile, mode: 'pause' }));
  const result = run(monday, 'limits', '--config', config);
  assert.equal(result.status, 2);
  assert.match(result.stdout, /pause at 35%/);
  assert.doesNotMatch(result.stdout, /handoff at 25%/);
});

test('a live quota check and resume both honor exhaustion reported during the read', t => {
  const { cwd, run, requests } = fixture(t, {
    read: 1, response: quota,
    update: { rateLimits: { primary: { ...quota.rateLimits.primary, usedPercent: 100 } } },
  });
  const store = new RunStore(cwd, 'saved');
  store.save({ cwd, id: store.id, status: 'waiting-for-budget', goal: 'Inspect the draft.', config: { warningRemaining: 30, handoffRemaining: 15 } });
  assert.match(run(monday, 'resume', '--run', store.id).stderr, /No safe start/);
  const live = run(monday, 'limits', '--run', store.id);
  assert.equal(live.status, 2, live.stdout);
  assert.match(live.stdout, /primary: 0% remaining .*10080 min/);
  assert.doesNotMatch(requests(), /thread\/|turn\//);
});

test('missing or invalid saved settings never fall back to global quota', t => {
  const { cwd, run, config } = fixture(t);
  const store = new RunStore(cwd, 'legacy');
  const check = (...args) => run(monday, 'limits', '--run', store.id, ...args);
  assert.equal(check().status, 1);
  for (const settings of [undefined, {}, [], { warningRemaining: -1 }]) {
    store.save({ cwd, id: store.id, config: settings });
    assert.equal(check().status, 1);
  }
  store.save({ cwd, id: store.id, config: { warningRemaining: 50 }, monitor: { expected: [] } });
  assert.equal(check().status, 1);
  writeFileSync(join(store.dir, 'state.json'), '{');
  assert.equal(check().status, 1);
  store.save({ cwd, id: store.id, config: { warningRemaining: 50, handoffRemaining: 30 } });
  assert.equal(check('--config', config).status, 1);
  assert.equal(existsSync(join(cwd, 'requests.log')), false);
  assert.equal(check().status, 2);
});

test('CLI limits displays the effective weekday policy, including fallback and unavailable quota', t => {
  const { run, config, setQuota, requests } = fixture(t);
  const { primary, secondary } = quota.rateLimits;
  setQuota({ rateLimits: {
    primary: { ...primary, resetsAt: null }, secondary: { ...secondary, resetsAt: null },
  } });
  const standard = run(monday, 'limits');
  assert.equal(standard.status, 0, standard.stderr);
  assert.equal(standard.stdout, [
    'Limit data: fresh',
    'codex/primary: 100% remaining | 10080 min | reset unknown | warn at 10%, pause at 3%',
    'codex/secondary: 25% remaining | 300 min | reset unknown | warn at 15%, pause at 5%',
    '',
  ].join('\n'));

  const profiled = run(monday, 'limits', '--config', config);
  assert.equal(profiled.status, 2, profiled.stderr);
  assert.match(profiled.stdout, /5h thresholds \(mon, Europe\/Berlin, weekday profile\) \| warn at 35% \| handoff at 25%\n$/);
  const fallback = run(monday + 1000, 'limits', '--config', config);
  assert.equal(fallback.status, 0, fallback.stderr);
  assert.match(fallback.stdout, /5h thresholds \(tue, Europe\/Berlin, fallback\) \| warn at 15% \| handoff at 5%\n$/);

  setQuota({});
  const missing = run(monday, 'limits', '--config', config);
  assert.equal(missing.status, 2, missing.stderr);
  assert.match(missing.stdout, /^Limit data: unknown\nNo limit buckets available/);
  assert.match(missing.stdout, /no usable 5h reading/);

  setQuota(quota);
  const expired = run(resetsAt * 1000, 'limits', '--config', config);
  assert.equal(expired.status, 2, expired.stderr);
  assert.match(expired.stdout, /codex\/secondary: reset needs fresh confirmation/);
  assert.match(expired.stdout, /no usable 5h reading/);
  assert.doesNotMatch(expired.stdout, /codex\/secondary: 25% remaining/);
  assert.deepEqual(requests().trim().split('\n'), Array.from(
    { length: 5 }, () => ['initialize', 'initialized', 'account/rateLimits/read'],
  ).flat());
});

test('limits explains a fresh hold and displays the same decimal percentage as a saved task', t => {
  const { run, setQuota, config } = fixture(t);
  writeFileSync(config, JSON.stringify({ handoffRemaining: 10.2 }));
  setQuota({ rateLimits: { limitId: '\x1b[31mweekly\x1b[0m', primary: { ...quota.rateLimits.primary, usedPercent: 89.8 } } });
  const live = run(monday, 'limits', '--config', config);
  assert.equal(live.status, 2);
  assert.match(live.stdout, /weekly\/primary: 10\.2% remaining/);
  assert.match(live.stdout, /Pause threshold reached/);
  assert.doesNotMatch(live.stdout, /\x1b/);
  assert.equal(run(monday, 'start', '--config', config, '--prompt', 'Synthetic task').status, 1);
  const [{ id }] = JSON.parse(run(monday, 'status', '--json').stdout);
  assert.match(run(monday, 'status', '--run', id, '--summary').stdout, /Weekly window: 10\.2% remaining/);
  setQuota({ rateLimitsByLimitId: { '\x1b[31munavailable': null } });
  const missing = run(monday, 'limits');
  assert.equal(missing.status, 2);
  assert.doesNotMatch(missing.stdout, /\x1b/);
});

test('a five-hour update cannot hide weekly exhaustion during the final CLI quota read', t => {
  const { primary, secondary } = quota.rateLimits;
  const { run, requests } = fixture(t, {
    update: { rateLimits: { secondary: { ...secondary, usedPercent: 76 } } },
    response: { rateLimits: { primary: { ...primary, usedPercent: 100 }, secondary } },
  });
  const started = run(monday, 'start', '--prompt', 'Synthetic task');
  assert.doesNotMatch(requests(), /turn\/start/);
  assert.equal(started.status, 1, started.stderr);
  assert.match(started.stderr, /critical or unavailable before turn start/);
  const { id, status } = JSON.parse(run(monday, 'status').stdout);
  assert.equal(status, 'waiting-for-budget');
  function checkWeeklyBlock() {
    const before = requests();
    const summary = run(monday + 86400000, 'status', '--run', id, '--summary');
    assert.equal(summary.status, 0, summary.stderr);
    assert.match(summary.stdout, /Saved quota check \(offline\): 2026-12-28T22:59:59.000Z/);
    assert.match(summary.stdout, /Weekly window: 0% remaining \(exhausted\)/);
    assert.doesNotMatch(summary.stdout, /5-hour window|codex\/primary/);
    assert.match(summary.stdout, /Recheck.*limits.*resume manually/);
    assert.equal(requests(), before);
  }
  checkWeeklyBlock();
  const resumed = run(monday, 'resume', '--run', id);
  assert.equal(resumed.status, 1, resumed.stderr);
  assert.match(resumed.stderr, /critical or unavailable before turn start/);
  assert.match(requests(), /thread\/resume\naccount\/rateLimits\/read/);
  assert.doesNotMatch(requests(), /turn\/start/);
  checkWeeklyBlock();
});

test('blocked start and resume explain account and missing quota without starting a turn', t => {
  const { run, requests, setQuota } = fixture(t);
  setQuota({ rateLimits: { ...quota.rateLimits, spendControlReached: true } });
  assert.equal(run(monday, 'start', '--prompt', 'Synthetic task').status, 1);
  const { id } = JSON.parse(run(monday, 'status').stdout);
  const summary = () => run(monday, 'status', '--run', id, '--summary').stdout;
  assert.match(summary(), /The account had reached a limit/);
  setQuota({});
  assert.equal(run(monday, 'resume', '--run', id).status, 1);
  assert.match(summary(), /Quota unknown.*unavailable/);
  assert.doesNotMatch(requests(), /thread\/|turn\//);
});

test('ordinary usage denial blocks the CLI until Codex confirms recovery for the saved run', t => {
  const { run, requests, setQuota } = fixture(t);
  setQuota({ ...quota, ordinaryUsageAllowed: false });
  const start = run(monday, 'start', '--prompt', 'Synthetic task');
  assert.doesNotMatch(requests(), /thread\/|turn\//);
  assert.equal(start.status, 1, start.stderr);
  const { id, status } = JSON.parse(run(monday, 'status').stdout);
  assert.equal(status, 'waiting-for-budget');
  assert.match(run(monday, 'status', '--run', id, '--summary').stdout, /ordinary usage/i);
  setQuota({ ...quota, ordinaryUsageAllowed: null });
  const live = run(monday, 'limits', '--run', id);
  assert.equal(live.status, 2);
  assert.match(live.stdout, /Ordinary usage is blocked/);
  assert.equal(run(monday, 'resume', '--run', id).status, 1);
  assert.doesNotMatch(requests(), /thread\/|turn\//);
  setQuota({ ...quota, ordinaryUsageAllowed: true });
  assert.equal(run(monday, 'resume', '--run', id).status, 0);
  assert.equal(requests().split('\n').filter(method => method === 'turn/start').length, 1);
});

test('a final account denial overrides healthy quota updates before turn start', t => {
  const { run, requests } = fixture(t, { update: quota, response: { ...quota, ordinaryUsageAllowed: false } });
  const start = run(monday, 'start', '--prompt', 'Synthetic task');
  assert.match(start.stderr, /critical or unavailable before turn start/);
  assert.match(requests(), /thread\/start/);
  assert.doesNotMatch(requests(), /turn\/start/);
});

test('loaded threads cannot start or resume using a healthy default gateway allowance', t => {
  const { cwd, run, requests, setQuota } = fixture(t, { scoped: { result: { ...quota, ordinaryUsageAllowed: false } } });
  const gateway = {
    limitId: 'custom', primary: null, secondary: null, spendControlReached: false,
    individualLimit: { unit: 'usd', used: '12.00', limit: '20.00', remainingPercent: 40, resetsAt },
  };
  setQuota({ rateLimits: gateway, rateLimitsByLimitId: { custom: gateway } });
  const started = run(monday, 'start', '--prompt', 'Synthetic task');
  assert.doesNotMatch(requests(), /turn\/start/);
  assert.equal(started.status, 1);
  const { id } = JSON.parse(run(monday, 'status').stdout);
  assert.match(run(monday, 'status', '--run', id, '--summary').stdout, /ordinary usage/i);
  assert.equal(run(monday, 'resume', '--run', id).status, 1);
  assert.doesNotMatch(requests(), /turn\/start/);
  assert.equal(readFileSync(join(cwd, 'scopes.log'), 'utf8'), 'default\nsynthetic\ndefault\n');
});

test('unavailable thread quota never retries against the default provider', t => {
  const error = { code: -32600, message: 'usage is unavailable', data: { reason: 'usageUnavailable' } };
  const { cwd, run, requests } = fixture(t, { scoped: { error } });
  const start = run(monday, 'start', '--prompt', 'Synthetic task');
  assert.equal(start.status, 1);
  assert.match(start.stderr, /usage is unavailable/);
  assert.equal(readFileSync(join(cwd, 'scopes.log'), 'utf8'), 'default\nsynthetic\n');
  assert.doesNotMatch(requests(), /turn\/start/);
});

test('limits --plugin distinguishes local settings from chat hooks and points to offline review', t => {
  const { cwd, env, run, setQuota, requests } = fixture(t);
  env.CODEX_HOME = cwd;
  env.SOFT_LANDING_CODEX = 'off';
  const healthy = run(monday, 'limits', '--plugin');
  assert.equal(healthy.status, 0, healthy.stderr);
  assert.match(healthy.stdout, /Limit data: fresh/);
  assert.match(healthy.stdout, /Configured mode: All chats/);
  assert.match(healthy.stdout, /SOFT_LANDING_CODEX=off in this environment/);
  assert.match(healthy.stdout, /Chat hooks not verified/);
  delete env.SOFT_LANDING_CODEX;
  writeFileSync(join(cwd, 'soft-landing.json'), '{"onMentionOnly":true}');
  setQuota({});
  const missing = run(monday, 'limits', '--plugin');
  assert.equal(missing.status, 1, missing.stderr);
  assert.match(missing.stdout, /Configured mode: Selected chats/);
  assert.match(missing.stdout, /Chat hooks not verified.*\/hooks/);
  assert.match(missing.stdout, /Use Soft Landing\./);
  assert.doesNotMatch(missing.stdout, /SOFT_LANDING_CODEX/);
  assert.match(missing.stdout, /Offline.*status --pick/);
  const before = requests();
  assert.doesNotMatch(before, /thread\/|turn\//);
  const review = run(monday, 'status', '--pick');
  assert.equal(review.status, 0, review.stderr);
  assert.match(review.stdout, /No tasks in this project/);
  assert.equal(requests(), before);
});

test('limits --plugin identifies a stale CODEX_BIN without exposing the path or blocking offline review', t => {
  const { cwd, env, run } = fixture(t);
  env.CODEX_HOME = cwd;
  env.CODEX_BIN = join(cwd, 'private-old-version', 'codex.exe');
  const check = run(monday, 'limits', '--plugin');
  assert.equal(check.status, 1);
  assert.match(check.stdout, /Chat hooks not verified/);
  assert.match(check.stderr, /Set CODEX_BIN to the full path/);
  assert.match(check.stderr, /Offline.*status --pick/);
  assert.doesNotMatch(check.stdout + check.stderr, /private-old-version|connection|sign-in|If checks are active/);
  const review = run(monday, 'status', '--pick');
  assert.equal(review.status, 0, review.stderr);
  assert.match(review.stdout, /No tasks in this project/);
  assert.equal(existsSync(join(cwd, 'requests.log')), false);
});

test('weekly-only defaults agree across the Codex hook, CLI and managed start while legacy 20/5 holds', t => {
  const { cwd, run, env, setQuota } = fixture(t);
  env.CODEX_HOME = cwd;
  const hook = fileURLToPath(new URL('../skills/codex/run.cjs', import.meta.url));
  const event = 'UserPromptSubmit';
  function check(usedPercent) {
    setQuota({ rateLimits: { primary: { usedPercent, windowDurationMins: 10080 } } });
    const result = spawnSync(process.execPath, [hook, event], {
      cwd, encoding: 'utf8', windowsHide: true, timeout: 10000,
      env: { ...env, CODEX_BIN: process.execPath, PLUGIN_DATA: join(cwd, 'data'), SystemRoot: process.env.SystemRoot || '' },
      input: JSON.stringify({ hook_event_name: event, session_id: 'chat', turn_id: String(usedPercent), prompt: 'Use Soft Landing.' }),
    });
    assert.equal(result.status, 0, result.stderr);
    return JSON.parse(result.stdout);
  }
  assert.equal(check(97).decision, 'block');
  assert.equal(run(monday, 'limits', '--plugin').status, 2);
  assert.match(check(96).systemMessage, /7d.*4% remaining[\s\S]*10%.*3%/);
  const preview = run(monday, 'limits', '--plugin');
  assert.equal(preview.status, 0, preview.stderr);
  assert.match(preview.stdout, /10080 min.*warn at 10%, pause at 3%/);
  assert.doesNotMatch(preview.stdout, /5h/);
  // Deliver completion before the warning acknowledgment, independent of pipe timing.
  env.COMPLETE_ON_STEER = '1';
  const start = run(monday, 'start', '--prompt', 'Check draft');
  assert.equal(start.status, 0, start.stderr);
  const [id] = readdirSync(join(cwd, '.soft-landing', 'runs'));
  const store = new RunStore(cwd, id);
  const state = store.load();
  assert.equal(state.status, 'turn-completed');
  assert.equal(existsSync(join(cwd, '.soft-landing', 'controller.lock')), false);
  assert.equal(state.warnings.length, 1);
  const [receipt] = state.warnings;
  assert.equal(receipt.status, 'accepted');
  assert.equal(receipt.acceptedTurnId, receipt.turnId);
  assert.deepEqual(receipt.warnings.map(w => [w.severity, w.remaining]), [['warning', 4]]);
  assert.equal(state.config.windowThresholds.weekly.handoffRemaining, 3);
  assert.equal(run(monday, 'limits', '--run', id).status, 0);
  delete state.config.windowThresholds;
  store.save(state);
  assert.equal(run(monday, 'limits', '--run', id).status, 2);
});

test('doctor offers offline review only for failed text checks', t => {
  const { cwd, run, env, setQuota } = fixture(t);
  const healthy = run(monday, 'doctor');
  assert.equal(healthy.status, 0, healthy.stdout);
  assert.doesNotMatch(healthy.stdout, /Offline review/);
  setQuota({ rateLimits: {} });
  for (const cause of ['Quota data is missing or incomplete', 'Set CODEX_BIN']) {
    if (cause === 'Set CODEX_BIN') env.CODEX_BIN = join(cwd, 'private-missing.exe');
    const json = run(monday, 'doctor', '--json');
    assert.equal(json.status, 2);
    const { error } = JSON.parse(json.stdout);
    assert.ok(error.startsWith(cause), error);
    assert.doesNotMatch(json.stdout, /Offline review|private-missing/);
    const text = run(monday, 'doctor');
    assert.equal(text.status, 2);
    assert.ok(text.stdout.includes(error), text.stdout);
    assert.doesNotMatch(text.stdout, /private-missing/);
    assert.match(text.stdout, /Offline review: run status --pick with this CLI in your project folder\./);
  }
});
