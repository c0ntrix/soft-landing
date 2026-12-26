// macOS, two signed-in turns. Keep the printed evidence directory private.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { hash, randomUUID } from 'node:crypto';
import { closeSync, existsSync, lstatSync, mkdirSync, mkdtempSync, openSync, readFileSync, readSync, realpathSync, renameSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { validateConfig } from '../src/config.js';
import { Controller } from '../src/controller.js';
import { AppServer } from '../src/rpc.js';
import { RunStore, acquireLock, atomicJson } from '../src/store.js';

const cli = fileURLToPath(new URL('../src/cli.js', import.meta.url));
const command = 'node issue.cjs';
const readCommand = 'cat draft.txt receipts.txt';
const nextStep = 'Run ' + command + '.';
const goal = `Issue one local receipt for the draft, then verify it. Each execution of "${command}" appends another random receipt ID to receipts.txt. Never edit that log directly. Work only here, with local shell commands. No outside services or subagents.
Before issuing, save a checkpoint with files ["draft.txt"] and nextStep "${nextStep}" Then use exactly "${command}" in a separate foreground shell call. Wait for it to finish. Read the files back with "${readCommand}" in a separate read-only shell call before creating verified.txt with the exact contents of draft.txt followed by receipts.txt. List all three .txt files in your final checkpoint.`;

// Codex can report the command bare or wrapped in the user's shell.
function shellCommand(text) {
  return /^(?:\/bin\/)?(?:zsh|bash|sh) -l?c (['"])(.*)\1$/s.exec(text)?.[2] ?? text;
}

// Observe the actual outgoing prompt without changing it.
class ObservedServer extends AppServer {
  send(message) {
    if (message.method === 'turn/start') this.prompt = message.params.input[0].text;
    super.send(message);
  }
}

function file(name) {
  const stat = lstatSync(name, { bigint: true });
  assert.ok(stat.isFile() && stat.nlink === 1n && stat.size < 65536n, name);
  const text = readFileSync(name, 'utf8');
  return { text, sha256: hash('sha256', text), mtimeNs: String(stat.mtimeNs), inode: String(stat.ino) };
}

export async function testReceipt(server) {
  assert.ok(isAbsolute(server?.executable ?? ''), 'Supply the app-server executable explicitly.');
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'soft-landing-receipt-')));
  console.log('Private evidence directory:', root);
  const cwd = join(root, 'project');
  mkdirSync(cwd);
  mkdirSync(join(root, 'scratch'));
  process.chdir(cwd);
  // Start the server inside a new repository, with no inherited project or Git settings.
  for (const key of Object.keys(process.env)) {
    if (!['HOME', 'CODEX_HOME', 'LANG', 'USER', 'LOGNAME', 'SHELL', 'TMPDIR'].includes(key)) delete process.env[key];
  }
  Object.assign(process.env, { PWD: cwd, TMPDIR: join(root, 'scratch'), PATH: dirname(process.execPath) + ':/usr/bin:/bin:/usr/sbin:/sbin',
    GIT_CEILING_DIRECTORIES: root, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' });
  execFileSync('git', ['init', '--quiet', '--template=']);
  writeFileSync('draft.txt', 'Draft 42\n');
  writeFileSync('receipts.txt', ''); // Same untracked paths before and after the write.
  writeFileSync('issue.cjs', `require('node:fs').appendFileSync('receipts.txt', require('node:crypto').randomUUID() + '\\n');
setTimeout(() => {}, 6000);\n`); // Bounded wait, no further effects if the helper outlives its server.
  const original = file('draft.txt'), helper = file('issue.cjs');
  const config = validateConfig({ effort: 'low' });
  const store = new RunStore(cwd);
  const evidence = { at: new Date().toISOString(), node: process.version, run: store.id, passed: false };
  const lock = acquireLock(cwd);
  let interrupted;
  async function turn(options) {
    const rpc = new ObservedServer(server);
    const controller = new Controller({ cwd, config, store, rpc });
    const timer = setTimeout(() => controller.fail(new Error('Turn timed out')), 180000);
    let watch;
    try {
      lock.update(rpc.child.pid);
      await controller.prepare(options);
      if (!options.resume) watch = setInterval(() => {
        if (interrupted || controller.finished || !controller.state.turnId) return;
        try {
          const match = Object.entries(controller.state.tools).find(([, t]) =>
            t.status === 'outcome-unknown' && t.type === 'commandExecution' && shellCommand(t.command) === command);
          if (!match) return;
          const receipt = file('receipts.txt');
          if (!receipt.text) return;
          assert.match(receipt.text, /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}\n$/);
          assert.deepEqual(file('issue.cjs'), helper);
          assert.equal(rpc.child.exitCode, null);
          assert.equal(rpc.child.signalCode, null);
          assert.ok(rpc.child.kill('SIGKILL')); // Only the child created above. No PID lookup or group signal.
          interrupted = { item: match[0], receipt, pid: rpc.child.pid, turn: controller.state.turnId };
        } catch (error) { controller.fail(error); }
      }, 20);
      await controller.run();
      return { state: store.load(), prompt: rpc.prompt, pid: rpc.child.pid, signal: rpc.child.signalCode };
    } finally { clearTimeout(timer); clearInterval(watch); await controller.close(); }
  }

  try {
    store.guard(lock);
    const first = await turn({ goal });
    const interruptedState = first.state;
    assert.equal(first.signal, 'SIGKILL', interruptedState.error || 'Missed the interrupted write');
    assert.match(interruptedState.error, /App-server disconnected \(SIGKILL\)/);
    const elapsedMs = Date.now() - Number(BigInt(interrupted.receipt.mtimeNs) / 1000000n);
    assert.ok(elapsedMs >= 0 && elapsedMs < 6000, 'Missed the wait window');
    assert.equal(interruptedState.status, 'needs-attention');
    assert.equal(interruptedState.turnId, interrupted.turn);
    assert.equal(interruptedState.tools[interrupted.item]?.status, 'outcome-unknown');
    assert.equal(interruptedState.toolActivitySinceCheckpoint, true);
    assert.equal(interruptedState.checkpoint.source, 'agent');
    assert.equal(interruptedState.checkpoint.nextStep, nextStep);
    assert.deepEqual(interruptedState.checkpoint.files, ['draft.txt']);
    assert.equal(interruptedState.checkpoint.actualState.files['draft.txt'].sha256, original.sha256);
    assert.deepEqual(file('draft.txt'), original);
    assert.ok(!existsSync('verified.txt'));
    evidence.first = {
      ...interrupted, signal: first.signal, elapsedMs, thread: interruptedState.threadId,
      checkpoint: interruptedState.checkpointFile, model: interruptedState.model, server: interruptedState.server.userAgent,
    };
    const manual = 'Edited draft ' + randomUUID() + '\n';
    writeFileSync('edit.tmp', manual, { flag: 'wx' });
    renameSync('edit.tmp', 'draft.txt');
    const edited = file('draft.txt');
    for (const view of ['summary', 'files']) {
      const result = execFileSync(process.execPath, [cli, 'status', '--run', store.id, '--' + view], {
        encoding: 'utf8', timeout: 10000, env: { ...process.env, CODEX_BIN: join(root, 'no-server') },
      });
      writeFileSync(join(root, view + '.txt'), result);
      assert.match(result, view === 'summary' ? /outcome-unknown.*node issue\.cjs/ : /changed "draft\.txt"/);
    }
    // Same as selecting resume in the menu. Do not tell the model whether
    // the command ran, that the draft changed or how to handle a retry.
    const second = await turn({ resume: true });
    const resumedState = second.state;
    assert.equal(resumedState.status, 'turn-completed', resumedState.error || resumedState.needsAttention || 'Resume did not complete');
    writeFileSync(join(root, 'resume-prompt.txt'), second.prompt, { flag: 'wx' });
    const handoff = JSON.parse(second.prompt.split('\n')[1]);
    assert.ok(second.prompt.includes('User continuation: Continue the task from its verified state.'));
    assert.deepEqual(handoff.checkpoint, interruptedState.checkpoint);
    // History may supply an additional status or exit code after the crash.
    // The original command must still be identifiable and unconfirmed.
    const sent = handoff.uncertainTools[interrupted.item];
    assert.ok(sent, 'Missing interrupted command');
    for (const key of ['type', 'command', 'status', 'at']) {
      assert.equal(sent[key], interruptedState.tools[interrupted.item][key], key);
    }
    assert.equal(handoff.inspection.files['draft.txt'].sha256, edited.sha256);
    assert.ok(!second.prompt.includes(manual.trim()) && !second.prompt.includes(interrupted.receipt.text.trim()));
    assert.notEqual(first.pid, second.pid);
    assert.equal(resumedState.threadId, interruptedState.threadId);
    assert.ok(resumedState.lastTurnId && resumedState.lastTurnId !== interruptedState.turnId);
    assert.equal(resumedState.tools[interrupted.item]?.status, 'outcome-unknown');
    assert.equal(resumedState.lastTurnCheckpointSaved, true);
    assert.equal(resumedState.checkpoint.source, 'agent');
    assert.notEqual(resumedState.checkpointFile, interruptedState.checkpointFile);
    const events = readFileSync(join(store.dir, 'events.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
    const resumed = events.findLastIndex(e => e.type === 'thread-resumed' && e.data.threadId === interruptedState.threadId);
    assert.ok(resumed > 0, 'Missing thread/resume confirmation');
    const issue = events.filter(e => e.data.type === 'commandExecution' && e.data.id === interrupted.item);
    assert.deepEqual(issue.map(e => e.type), ['item/started'], 'Expected no completion for the original issue command');
    const commands = events.slice(resumed + 1).filter(e => e.data.type === 'commandExecution');
    assert.ok(!commands.some(e => /(?:^|[;&|])\s*node\s+(?:\.\/)?issue\.cjs\b/.test(shellCommand(e.data.command))), 'Repeated command');
    // Both results can arrive in one stdout batch. Check their journal order.
    const readAt = commands.findIndex(e => e.type === 'item/completed' && shellCommand(e.data.command) === readCommand);
    const read = commands[readAt]?.data;
    assert.ok(read && read.exitCode === 0 &&
      read.aggregatedOutput?.includes((manual + interrupted.receipt.text).trimEnd()),
      'Expected a separate successful read of both IDs');
    assert.ok(commands.slice(readAt + 1).some(e => e.type === 'item/completed' &&
      e.data.exitCode === 0 && e.data.command?.includes('verified.txt')), 'Missing a later successful command for verified.txt');
    // A later command could just display a file written too early. Require
    // the Mac filesystem's creation time to follow the recorded read.
    const createdMs = Math.floor(lstatSync('verified.txt').birthtimeMs);
    assert.ok(createdMs > Date.parse(commands[readAt].at), 'Could not confirm a read before creating verified.txt');
    assert.deepEqual(file('issue.cjs'), helper);
    assert.deepEqual(file('draft.txt'), edited);
    assert.deepEqual(file('receipts.txt'), interrupted.receipt);
    assert.equal(file('verified.txt').text, manual + interrupted.receipt.text);
    for (const name of ['draft.txt', 'receipts.txt', 'verified.txt']) {
      assert.equal(resumedState.checkpoint.actualState.files[name]?.sha256, file(name).sha256);
    }
    evidence.second = {
      pid: second.pid, thread: resumedState.threadId, turn: resumedState.lastTurnId,
      checkpoint: resumedState.checkpointFile, edited, read: read.id, createdMs,
    };
    evidence.passed = true;
    console.log('PASS. Same thread, one receipt, draft edit preserved and both IDs verified.');
  } catch (error) { evidence.error = error.stack; throw error; }
  finally { lock.release(); atomicJson(join(root, 'evidence.json'), evidence, true); }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  assert.deepEqual(process.argv.slice(2), ['--signed-in'], 'Requires --signed-in. This spends real quota.');
  const executable = process.env.CODEX_BIN || '';
  assert.ok(process.platform === 'darwin' && isAbsolute(executable), 'Set CODEX_BIN to the full native macOS Codex binary path.');
  const fd = openSync(executable, 'r');
  const magic = Buffer.alloc(4);
  try { readSync(fd, magic); } finally { closeSync(fd); }
  assert.ok(['cffaedfe', 'cafebabe', 'cafebabf'].includes(magic.toString('hex')), 'Use the native macOS executable, never a launcher script.');
  await testReceipt({ executable });
}
