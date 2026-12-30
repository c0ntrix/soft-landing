import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { findClaude } from '#app/environment.js';

const cli = fileURLToPath(import.meta.resolve('#app/cli.js'));
const posix = { skip: process.platform === 'win32' };
const fake = `#!/usr/bin/env node
const { writeFileSync, readFileSync, statSync } = require('node:fs');
const { dirname, join } = require('node:path');
const args = process.argv.slice(2);
const dir = dirname(args[3]);
const files = ['settings', 'policy', 'mcp'].map(name => join(dir, name + '.json'));
const [settings, policy, mcp] = files.map(file => JSON.parse(readFileSync(file, 'utf8')));
const modes = [dir, ...files].map(path => statSync(path).mode & 0o777);
writeFileSync(process.env.RECORD, JSON.stringify({ args, dir, settings, policy, mcp, modes, cwd: process.cwd() }));
process.exitCode = Number(process.env.RESULT || 0);
`;

function terminal(t) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "Claude's $test 例-")));
  t.after(() => rmSync(root, { force: true, recursive: true }));
  const bin = join(root, '.local', 'bin');
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(root, 'package.json'), '{}');
  const executable = join(bin, 'claude');
  writeFileSync(executable, fake, { mode: 0o700 });
  const cwd = join(root, "project ' & $HOME");
  mkdirSync(cwd);
  const tty = join(root, 'tty.cjs');
  writeFileSync(tty, 'for (const s of [process.stdin, process.stdout]) Object.defineProperty(s, "isTTY", {value: true});');
  const env = { HOME: root, TMPDIR: root, RECORD: join(root, 'invocation.json'), PATH: dirname(process.execPath) + ':/usr/bin:/bin' };
  const run = (args, extra, interactive = true) => spawnSync(process.execPath,
    [...(interactive ? ['--require', tty] : []), cli, 'claude', '--cwd', cwd, ...args],
    { cwd: root, encoding: 'utf8', env: { ...env, ...extra }, timeout: 10000 });
  return { cwd, run, env, executable, read: () => JSON.parse(readFileSync(env.RECORD, 'utf8')) };
}

test('Claude launches once with temporary hooks and a scoped MCP server, leaving permissions alone', posix, t => {
  const { cwd, run, read } = terminal(t);
  const result = run(['--thresholds', '30/15']);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /over 4 MiB skips the pause check/);
  assert.match(result.stdout, /Menu 4 shows portable save IDs/);
  assert.match(result.stdout, /Claude can read portable saves in this project/);
  const { args, dir, settings, policy, mcp, modes, cwd: actual } = read();
  const id = policy.sessionId;
  assert.match(id, /^[\da-f-]{36}$/);
  assert.deepEqual(args, ['--session-id', id, '--settings', join(dir, 'settings.json'), '--mcp-config', join(dir, 'mcp.json')]);
  assert.equal(actual, cwd);
  assert.deepEqual(policy, { cwd, sessionId: id, warningRemaining: 30, handoffRemaining: 15 });
  assert.deepEqual(modes, [0o700, 0o600, 0o600, 0o600]);
  assert.deepEqual(Object.keys(settings).sort(), ['hooks', 'statusLine']);
  const command = settings.statusLine.command;
  assert.ok(command.endsWith(' status'));
  assert.ok(command.includes("Claude'\\''s $test"));
  assert.ok(!command.includes(cwd));
  assert.deepEqual(Object.keys(settings.hooks).sort(), ['PostToolBatch', 'UserPromptSubmit']);
  for (const [hook] of Object.values(settings.hooks)) {
    assert.equal(hook.hooks[0].command, command.slice(0, -6) + 'hook');
  }
  assert.deepEqual(mcp.mcpServers['soft-landing'], {
    type: 'stdio', command: process.execPath, args: [cli, 'mcp', '--cwd', cwd],
  });
  assert.ok(result.stdout.includes("' claude --cwd '"));
  assert.ok(result.stdout.includes("project '\\'' & $HOME' --resume " + id + ' --thresholds 30/15'));
  assert.equal(existsSync(dir), false);
});

test('a Claude launcher can find the bundled Node even when Finder omits it from PATH', posix, t => {
  const { run, read, executable } = terminal(t);
  const result = run([], { CLAUDE_BIN: executable, PATH: dirname(executable) });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(read().args[0], '--session-id');
  assert.match(result.stdout, /5h warn at 15%, pause at 5%.*7d warn at 10%, pause at 3%/);
  assert.doesNotMatch(result.stdout, /--thresholds/);
  assert.equal(read().policy.windowThresholds.weekly.handoffRemaining, 3);
  const resume = run(['--resume', read().policy.sessionId, '--thresholds', '20/5']);
  assert.match(resume.stdout, /--thresholds 20\/5/);
  assert.equal(read().policy.windowThresholds, undefined);
});

test('Claude resumes the requested session and cleans up on failure without suggesting it was saved', posix, t => {
  const { run, read, executable } = terminal(t);
  const id = '1cbd091d-3714-45f6-b510-5d2fd2b19981';
  const result = run(['--resume', id], { CLAUDE_BIN: executable, RESULT: '42' });
  assert.equal(result.status, 42, result.stderr);
  const { dir, args, policy } = read();
  assert.deepEqual(args.slice(0, 2), ['--resume', id]);
  assert.equal(policy.sessionId, id);
  assert.deepEqual([policy.warningRemaining, policy.handoffRemaining], [20, 5]);
  assert.doesNotMatch(result.stdout, /--resume/);
  assert.equal(existsSync(dir), false);
});

test('Claude rejects malformed or noninteractive launches before spawning a client', posix, t => {
  const { env, run } = terminal(t);
  assert.match(run(['--resume', '../other']).stderr, /session UUID/);
  assert.match(run([], {}, false).stderr, /interactive terminal/);
  assert.match(run([], { CLAUDE_BIN: './claude' }).stderr, /full path/);
  assert.equal(run(['--thresholds', '10/20']).status, 1);
  assert.throws(() => findClaude({ PATH: 'bin:.:', HOME: 'relative' }), /not found/);
  assert.equal(existsSync(env.RECORD), false);
});

test('Windows users have a portable alternative to POSIX hooks', { skip: process.platform !== 'win32' }, () => {
  const result = spawnSync(process.execPath, [cli, 'claude'], { encoding: 'utf8', timeout: 10000 });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /option 7 for portable saves/);
});
