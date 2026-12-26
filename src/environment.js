import { accessSync, constants, existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { delimiter, join, isAbsolute } from 'node:path';

export const version = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version;

function isExecutable(path, platform) {
  if (!path || !isAbsolute(path)) return false;
  try {
    if (platform !== 'win32') accessSync(path, constants.X_OK);
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

export function findClaude(env = process.env) {
  if (env.CLAUDE_BIN) {
    if (isExecutable(env.CLAUDE_BIN, process.platform)) return env.CLAUDE_BIN;
    throw new Error('Set CLAUDE_BIN to the full path of the Claude Code executable.');
  }
  const folders = (env.PATH || '').split(delimiter);
  if (env.HOME) folders.push(join(env.HOME, '.local/bin'));
  for (const folder of folders) {
    if (!isAbsolute(folder)) continue;
    const candidate = join(folder, 'claude');
    if (isExecutable(candidate, process.platform)) return candidate;
  }
  throw new Error('Claude Code was not found. Install the CLI or set CLAUDE_BIN to its full path.');
}

// Shared by the CLI, installer check and menu. Never execute a shell shim.
export function findCodex(env = process.env, platform = process.platform) {
  if (env.CODEX_BIN) {
    if (!isExecutable(env.CODEX_BIN, platform) || (platform === 'win32' && !env.CODEX_BIN.toLowerCase().endsWith('.exe'))) {
      throw new Error(platform === 'win32' ? 'Set CODEX_BIN to the full path of a native codex.exe.'
        : 'Set CODEX_BIN to the full path of an executable Codex CLI.');
    }
    return env.CODEX_BIN;
  }
  const name = platform === 'win32' ? 'codex.exe' : 'codex';
  for (const folder of (env.PATH || env.Path || '').split(platform === 'win32' ? ';' : ':')) {
    const candidate = join(folder, name);
    if (isExecutable(candidate, platform)) return candidate;
  }
  if (platform === 'darwin') {
    for (const candidate of [
      // Finder-launched installers and shortcuts may not inherit the shell's PATH.
      env.HOME && join(env.HOME, '.local/bin/codex'),
      env.HOME && join(env.HOME, 'Applications/Codex.app/Contents/Resources/codex'),
      '/Applications/Codex.app/Contents/Resources/codex',
      '/opt/homebrew/bin/codex', '/usr/local/bin/codex',
    ]) if (isExecutable(candidate, platform)) return candidate;
    throw new Error('Codex was not found. Install Codex and sign in with ChatGPT. For a custom installation, set CODEX_BIN to the Codex executable.');
  }
  if (platform !== 'win32') return name;
  const root = env.LOCALAPPDATA && join(env.LOCALAPPDATA, 'OpenAI', 'Codex', 'bin');
  const found = [];
  function scan(dir, depth) {
    if (!dir || !existsSync(dir) || depth < 0) return;
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const file = join(dir, entry.name);
      if (entry.isFile() && entry.name.toLowerCase() === 'codex.exe') found.push(file);
      else if (entry.isDirectory() && !entry.isSymbolicLink()) scan(file, depth - 1);
    }
  }
  scan(root, 3);
  // Native executable inside an npm CLI installation, if present.
  if (env.APPDATA) scan(join(env.APPDATA, 'npm', 'node_modules', '@openai'), 7);
  found.sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs);
  if (found[0]) return found[0];
  throw new Error('Codex was not found. Install the Codex desktop app, sign in with ChatGPT and try again. For a custom installation, set CODEX_BIN to the native codex.exe.');
}
