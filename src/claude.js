import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { lstatSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { claudeEventLimitMiB } from './config.js';
import { findClaude, spawnAgent } from './environment.js';
import { mcpSetup } from './mcp-config.js';
import { RunStore } from './store.js';

const hookScript = fileURLToPath(new URL('./claude-hooks.js', import.meta.url));
export const hookLimitNotice = `A hook event over ${claudeEventLimitMiB} MiB skips the pause check, even at low quota.`;
const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
export function claudeSessionProblem(cwd, value) {
  if (typeof value !== 'string' || !uuid.test(value)) return 'Use the Claude session UUID printed at launch. Review portable- IDs in menu 4.';
  const task = new RunStore(cwd, value.toLowerCase());
  if (lstatSync(task.dir, { throwIfNoEntry: false })) return 'That is a Codex task ID. Review it in menu 4.';
}

const quote = value => "'" + value.replaceAll("'", "'\\''") + "'";

// Claude runs its status line in a shell. Only quote paths owned by the
// launcher. The project path and policy travel as JSON, never shell text.
function settings(dir) {
  const command = [process.execPath, hookScript, dir].map(quote).join(' ');
  const hook = [{ hooks: [{ type: 'command', command: command + ' hook', timeout: 5 }] }];
  return {
    statusLine: { type: 'command', command: command + ' status' },
    hooks: { PostToolBatch: hook, UserPromptSubmit: hook },
  };
}

export async function launchClaude(cwd, { warningRemaining, handoffRemaining }, { resume, menu = false } = {}) {
  if (process.platform === 'win32') throw new Error('The Claude quota preview needs a POSIX terminal. Use menu option 7 for portable checkpoints on Windows.');
  const problem = resume !== undefined && claudeSessionProblem(cwd, resume);
  if (problem) throw new Error(problem);
  if (!process.stdin.isTTY || !process.stdout.isTTY) throw new Error('Run claude in an interactive terminal to see the quota indicator and permission prompts.');
  const executable = findClaude();
  const { config } = mcpSetup('claude', cwd);
  const sessionId = resume ?? randomUUID();
  const dir = mkdtempSync(join(realpathSync.native(tmpdir()), 'soft-landing-claude-'));
  function write(name, value) {
    const file = join(dir, name + '.json');
    writeFileSync(file, JSON.stringify(value), { flag: 'wx', mode: 0o600 });
    return file;
  }

  let child;
  // Claude shares the foreground process group and handles Ctrl+C itself.
  // Keep the settings available until it actually leaves the terminal.
  const interrupt = () => {};
  const terminate = () => child?.kill('SIGTERM');
  try {
    write('policy', { cwd, sessionId, warningRemaining, handoffRemaining });
    const args = [resume ? '--resume' : '--session-id', sessionId,
      '--settings', write('settings', settings(dir)), '--mcp-config', write('mcp', config)];
    console.log('Claude Code session ' + sessionId);
    console.log('Quota preview for this session. Look for Soft Landing in the status line after the first response.');
    console.log('Warn at ' + warningRemaining + '% left. Request a pause at ' + handoffRemaining + '% on a tool batch or prompt.');
    console.log('No check before launch. Without a recent reading, automatic pauses are off.');
    if (!menu) console.log(hookLimitNotice);
    console.log('Keep the session ID to reopen Claude. Menu 4 shows portable checkpoint IDs.');
    console.log('Claude can read portable checkpoints in this project.');
    process.on('SIGINT', interrupt);
    process.on('SIGTERM', terminate);
    process.on('SIGHUP', terminate);
    child = spawnAgent(executable, args, { cwd, stdio: 'inherit', preferPathNode: true });
    const [code, signal] = await once(child, 'close');
    process.exitCode = code ?? 1;
    if (menu && code !== 0) throw new Error('Claude Code exited with ' + (signal || 'code ' + code) + '.');
    if (code === 0) {
      const thresholds = warningRemaining + '/' + handoffRemaining;
      if (menu) {
        console.log('\nIf Claude saved the original session, choose 8 and the same project.');
        console.log('Claude session ID: ' + sessionId);
        console.log('Enter ' + thresholds + ' to reuse these thresholds.');
        return;
      }
      const cli = fileURLToPath(new URL('./cli.js', import.meta.url));
      console.log('\nIf Claude saved the original session, reopen it with Soft Landing');
      console.log('  ' + [quote(process.execPath), quote(cli), 'claude --cwd', quote(cwd), '--resume', sessionId,
        '--thresholds', thresholds].join(' '));
    }
  } finally {
    process.off('SIGINT', interrupt);
    process.off('SIGTERM', terminate);
    process.off('SIGHUP', terminate);
    rmSync(dir, { recursive: true, force: true });
  }
}
