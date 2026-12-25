import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const cli = fileURLToPath(new URL('../src/cli.js', import.meta.url));

test('CLI starts and resumes with the saved weekday profile and synthetic quota only', t => {
  const cwd = mkdtempSync(join(tmpdir(), 'soft-landing-weekday-'));
  t.after(() => rmSync(cwd, { force: true, recursive: true }));
  const monday = Date.parse('2026-12-28T22:59:59Z');
  const resetsAt = monday / 1000 + 3600;
  const config = join(cwd, 'profile.json');
  writeFileSync(config, JSON.stringify({
    weekdayThresholds: { timeZone: 'Europe/Berlin', days: {
      mon: { warningRemaining: 35, handoffRemaining: 25 },
    } },
  }));
  const clock = join(cwd, 'clock.cjs');
  writeFileSync(clock, 'Date.now = () => Number(process.env.SOFT_LANDING_TEST_NOW);\n');
  // Node as CODEX_BIN runs this local script for the CLI's literal app-server argument.
  writeFileSync(join(cwd, 'app-server'), `
    const { appendFileSync } = require('node:fs');
    const { createInterface } = require('node:readline');
    const send = msg => process.stdout.write(JSON.stringify(msg) + '\\n');
    createInterface({ input: process.stdin }).on('line', line => {
      const { id, method } = JSON.parse(line);
      appendFileSync('requests.log', method + '\\n');
      const reply = result => send({ id, result });
      if (method === 'initialize') reply({ userAgent: 'weekday-test' });
      else if (method === 'account/read') reply({ account: { type: 'chatgpt' } });
      else if (method === 'account/rateLimits/read') reply({ rateLimits: {
        primary: { usedPercent: 0, windowDurationMins: 10080, resetsAt: ${resetsAt + 50000} },
        secondary: { usedPercent: 75, windowDurationMins: 300, resetsAt: ${resetsAt} },
      } });
      else if (method === 'thread/start' || method === 'thread/resume') reply({ thread: { id: 'synthetic', status: { type: 'idle' } } });
      else if (method === 'turn/start') {
        reply({ turn: { id: 'turn' } });
        send({ method: 'turn/completed', params: { threadId: 'synthetic', turn: { id: 'turn', status: 'completed' } } });
      }
    });
  `);

  function run(now, command, ...args) {
    const result = spawnSync(process.execPath, ['--require', clock, cli, command, '--cwd', cwd, ...args], {
      cwd, env: { CODEX_BIN: process.execPath, SOFT_LANDING_TEST_NOW: String(now) },
      encoding: 'utf8', windowsHide: true, timeout: 10000,
    });
    assert.ifError(result.error);
    return result;
  }

  const started = run(monday, 'start', '--config', config, '--prompt', 'Synthetic task');
  assert.equal(started.status, 1, started.stderr);
  assert.match(started.stderr, /No safe start/);
  const { id } = JSON.parse(run(monday, 'status').stdout);
  rmSync(config);
  const stillBlocked = run(monday, 'resume', '--run', id);
  assert.equal(stillBlocked.status, 1, stillBlocked.stderr);
  assert.match(stillBlocked.stderr, /No safe start/);
  const requests = () => readFileSync(join(cwd, 'requests.log'), 'utf8');
  assert.doesNotMatch(requests(), /thread\/|turn\//);

  const resumed = run(monday + 1000, 'resume', '--run', id);
  assert.equal(resumed.status, 0, resumed.stderr);
  assert.match(resumed.stdout, /turn-completed/);
  assert.match(requests(), /thread\/start\naccount\/rateLimits\/read\nturn\/start/);
  const resumedThread = run(monday + 2000, 'resume', '--run', id);
  assert.equal(resumedThread.status, 0, resumedThread.stderr);
  assert.match(requests(), /thread\/resume\naccount\/rateLimits\/read\nturn\/start/);
});
