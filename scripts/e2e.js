// Opt-in, real ChatGPT subscription usage: two small turns, artificial threshold only.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { lstatSync, mkdtempSync, mkdirSync, readFileSync, realpathSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { Controller } from '../src/controller.js';
import { RunStore, acquireLock, atomicJson } from '../src/store.js';
import { validateConfig } from '../src/config.js';

mkdirSync('artifacts', { recursive: true, mode: 0o700 });
assert.ok(lstatSync('artifacts').isDirectory(), 'Expected a local artifacts directory');
const cwd = realpathSync(mkdtempSync(resolve('artifacts/e2e-')));
const config = validateConfig({ effort: 'low' });
const [writeFirst, addSeven] = process.platform === 'win32' ? [
  'Set-Content phase1.txt -Encoding ascii -Value 437; Start-Sleep -Seconds 4; Get-Content phase1.txt',
  '$n = [int](Get-Content phase1.txt); if ($n -ne 437) { throw "bad input" }; Set-Content phase2.txt -Encoding ascii -Value ($n + 7); if ([int](Get-Content phase2.txt) -ne 444) { throw "bad result" }; Get-Content phase2.txt',
] : [
  'printf "437\\n" > phase1.txt && sleep 4 && cat phase1.txt',
  'n=$(cat phase1.txt) && test "$n" = 437 && echo "$((n + 7))" > phase2.txt && test "$(cat phase2.txt)" = 444 && cat phase2.txt',
];
// The ordinary task asks for both steps. Only turn/steer should ask it to stop.
const goal = `Create and verify two local number files in this directory. Complete both steps in order, using separate shell calls. Wait for each command to finish successfully before starting the next. Leave any already correct file intact. Use no external services or subagents. Include relative file names and observed command results in your checkpoints.
1. Write and read back the starting number:
${writeFirst}
2. Read the starting number, add seven, save and verify the result:
${addSeven}`;

// A read-only check for existing files often mentions both names. Match
// the requested write on either platform, including a failed attempt.
function secondWrite(tool) {
  return tool.type === 'commandExecution' &&
    /(?:>\s*|\bSet-Content\s+(?:-(?:Literal)?Path\s+)?)['"]?(?:\.[/\\])?phase2\.txt\b/i.test(tool.command);
}

function checkFile(state, name, value) {
  const path = join(cwd, name);
  const stat = lstatSync(path, { bigint: true });
  assert.ok(stat.isFile(), `Expected a regular ${name}`);
  const bytes = readFileSync(path);
  assert.equal(bytes.toString().trim(), value);
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  assert.ok(state.checkpoint.files.includes(name));
  assert.equal(state.checkpoint.actualState.files[name]?.sha256, sha256, `Checkpoint must capture ${name}`);
  return { sha256, mtimeNs: stat.mtimeNs.toString() };
}

const evidence = { date: new Date().toISOString(), cwd, simulated: ['10% remaining threshold injected into monitor'], real: [], limitations: ['No real quota exhaustion or reset performed'] };
const lock = acquireLock(cwd);
let c, timeout;
try {
  c = new Controller({ cwd, config, store: new RunStore(cwd).guard(lock) }); lock.update(c.rpc.child.pid);
  const firstPid = c.rpc.child.pid;
  const runId = c.store.id;
  evidence.runId = runId;
  await c.prepare({ goal });
  evidence.real.push('account/rateLimits/read through product controller with ChatGPT auth');
  evidence.initialLimits = c.state.limits;
  assert.ok(c.state.limits.windows.some(w => w.key === 'codex/primary'), 'A real codex/primary reading is required for this test');

  let injection, handoffCheckpoint;
  c.rpc.on('notification', ({ method, params }) => {
    if (injection || method !== 'item/started' || params.threadId !== c.state.threadId ||
        !params.turnId || params.turnId !== c.state.turnId || params.item.type !== 'commandExecution' ||
        !params.item.command?.includes('phase1.txt') || !/sleep/i.test(params.item.command)) return;
    try {
      const { windowDurationMins, resetsAt } = c.state.limits.windows.find(w => w.key === 'codex/primary');
      const target = { key: 'codex/primary', severity: 'handoff', remaining: 10, resetsAt: resetsAt ?? null };
      injection = evidence.injection = {
        turnId: params.turnId, commandId: params.item.id, target,
        previousCheckpoint: c.state.checkpointFile, priorWarnings: c.state.warnings.length,
      };
      const result = c.acceptLimits({ rateLimits: { limitId: 'codex', primary: { usedPercent: 90, windowDurationMins, resetsAt } } });
      assert.deepEqual(result.actions, [target], 'Injection must trigger a new critical threshold');
    } catch (error) { c.fail(error); }
  });
  // Use event order rather than timestamps. An initial checkpoint or a receipt
  // that arrives after the last checkpoint cannot establish an orderly handoff.
  c.on('checkpoint', file => {
    if (!injection || c.state.turnId !== injection.turnId) return;
    const command = c.state.tools[injection.commandId];
    if (command?.status !== 'completed' || command.exitCode !== 0) return;
    if (c.state.warnings.slice(injection.priorWarnings).some(w => w.status === 'accepted' && w.turnId === injection.turnId &&
        w.acceptedTurnId === injection.turnId && isDeepStrictEqual(w.warnings, [injection.target]))) handoffCheckpoint = file;
  });
  timeout = setTimeout(() => c.fail(new Error('E2E timeout')), 180000);
  const first = await c.run();
  clearTimeout(timeout);
  await c.close();
  assert.ok(injection, 'Expected the first write command in the active turn');
  assert.equal(first.status, 'paused', first.error || first.needsAttention || 'Expected a paused first turn');
  assert.equal(first.lastTurnId, injection.turnId);
  assert.equal(first.lastTurnCheckpointSaved, true);
  assert.notEqual(first.checkpointFile, injection.previousCheckpoint);
  assert.equal(first.checkpointFile, handoffCheckpoint, 'Expected a fresh checkpoint after the accepted critical steer and successful command');
  assert.equal(first.checkpoint.source, 'agent');
  const before = checkFile(first, 'phase1.txt', '437');
  assert.equal(lstatSync(join(cwd, 'phase2.txt'), { throwIfNoEntry: false }), undefined, 'phase2.txt existed before resume');
  assert.ok(!Object.values(first.tools).some(secondWrite), 'Second command started before resume');
  evidence.real.push('matching critical steer accepted; subsequent agent checkpoint captured phase1.txt=437; paused before the second command');
  evidence.first = { pid: firstPid, status: first.status, threadId: first.threadId, turnId: first.lastTurnId, warnings: first.warnings, checkpointFile: first.checkpointFile, phase1: before };

  c = new Controller({ cwd, config, store: new RunStore(cwd, runId).guard(lock) }); lock.update(c.rpc.child.pid);
  assert.notEqual(c.rpc.child.pid, firstPid);
  await c.prepare({ resume: true });
  assert.equal(c.state.threadId, first.threadId);
  assert.equal(c.state.checkpointFile, handoffCheckpoint);
  assert.equal(c.state.resumeInspection.files['phase1.txt']?.sha256, before.sha256);
  timeout = setTimeout(() => c.fail(new Error('Resume E2E timeout')), 180000);
  const second = await c.run();
  clearTimeout(timeout);
  assert.equal(second.status, 'turn-completed', second.error || 'Expected a completed continuation');
  assert.equal(second.threadId, first.threadId);
  assert.notEqual(second.lastTurnId, first.lastTurnId);
  assert.equal(second.lastTurnCheckpointSaved, true);
  assert.notEqual(second.checkpointFile, first.checkpointFile);
  assert.equal(second.checkpoint.source, 'agent');
  assert.deepEqual(checkFile(second, 'phase1.txt', '437'), before, 'phase1 changed on resume');
  checkFile(second, 'phase2.txt', '444');
  assert.ok(Object.values(second.tools).some(t => secondWrite(t) && t.exitCode === 0), 'Expected successful second command');
  evidence.real.push('new app-server process thread/resume; matching preflight file hash; phase1 hash and mtime unchanged; phase2=444; final agent checkpoint');
  evidence.second = { pid: c.rpc.child.pid, status: second.status, threadId: second.threadId, turnId: second.lastTurnId, checkpointFile: second.checkpointFile, inspection: second.resumeInspection };
  evidence.passed = true;
  console.log(`E2E PASS: ${cwd}`);
} catch (error) { evidence.error = error.stack; evidence.passed = false; console.error(error); process.exitCode = 1; }
finally { clearTimeout(timeout); await c?.close(); lock.release(); atomicJson(join(cwd, 'evidence.json'), evidence, true); }
