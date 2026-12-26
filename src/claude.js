import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { findClaude } from './environment.js';
import { mcpConfig } from './mcp-config.js';

const hookScript = fileURLToPath(new URL('./claude-hooks.js', import.meta.url));
const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
export const isClaudeSessionId = value => typeof value === 'string' && uuid.test(value);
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
  if (resume !== undefined && !isClaudeSessionId(resume)) throw new Error('Use --resume with the Claude session UUID.');
  if (!process.stdin.isTTY || !process.stdout.isTTY) throw new Error('Run claude in an interactive terminal to see the quota indicator and permission prompts.');
  const executable = findClaude();
  const config = mcpConfig('claude', cwd);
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
    if (!menu) console.log('A hook event over 4 MiB skips the pause check, even at low quota.');
    console.log('Keep the session ID to reopen Claude. Menu 4 shows portable checkpoint IDs.');
    console.log('Claude can read portable checkpoints in this project.');
    process.on('SIGINT', interrupt);
    process.on('SIGTERM', terminate);
    process.on('SIGHUP', terminate);
    // Finder may omit Node from PATH. Let env-node launchers fall back to
    // this runtime while preserving Claude's usual tool search order.
    const PATH = [process.env.PATH, dirname(process.execPath)].filter(Boolean).join(delimiter);
    child = spawn(executable, args, { cwd, stdio: 'inherit', env: { ...process.env, PATH } });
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
