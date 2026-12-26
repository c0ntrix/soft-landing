import { hash } from 'node:crypto';
import { existsSync, lstatSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { delimiter, dirname, isAbsolute } from 'node:path';

function sameDirectory(expected, actual, { mustExist = false } = {}) {
  if (![expected, actual].every(path => typeof path === 'string' && isAbsolute(path))) return false;
  if (!mustExist && expected === actual) return true;
  // Let the filesystem resolve case, Unicode spellings, links and 8.3 paths.
  // path.relative would also fold case on case-sensitive Windows directories.
  try {
    const resolved = realpathSync.native(expected);
    return resolved === realpathSync.native(actual) && statSync(resolved).isDirectory();
  } catch { return false; }
}

export function sameWorkspace(expected, actual) {
  return sameDirectory(expected, actual, { mustExist: true });
}

export function mismatchedSetting(session, options) {
  // Resumed threads can retain historical metadata. Prefer the effective
  // settings, falling back only when an older server omits a field.
  const { thread, cwd = thread.cwd, modelProvider = thread.modelProvider, approvalPolicy, sandbox } = session;
  if (cwd !== undefined && !sameWorkspace(options.cwd, cwd)) return 'project folder';
  if (approvalPolicy !== undefined && approvalPolicy !== options.approvalPolicy) return 'approval policy';
  if (modelProvider !== undefined && modelProvider !== options.modelProvider) return 'OpenAI provider';
  if (sandbox !== undefined && sandbox?.type !== 'readOnly' &&
      !(sandbox?.type === 'workspaceWrite' && options.sandbox === 'workspace-write')) return 'sandbox';
}

export function assertSameHome(expected, actual) {
  if (expected && !sameDirectory(expected, actual)) {
    throw new Error('Codex could not confirm the original profile for this task. Reopen it with the same CODEX_HOME.');
  }
}

// A profile can be signed into a different ChatGPT user or workspace.
// Older servers omit these IDs. Once supplied, require the same one.
export function checkedOwner(state, field, id) {
  if (id == null && state[field] === undefined) return;
  if (typeof id === 'string' && id.trim()) {
    const fingerprint = hash('sha256', JSON.stringify([state.id, field, id]));
    if (state[field] === undefined || state[field] === fingerprint) return fingerprint;
  }
  throw new Error('Codex could not confirm the original ChatGPT account. Check your sign-in and workspace before continuing.');
}

// Read only when starting Codex. Offline status and examples need no profile.
function installedHome() {
  const marker = new URL('../runtime/portable.txt', import.meta.url);
  const profile = new URL('../runtime/codex-home.txt', import.meta.url);
  try {
    // Only the ZIP carries this marker. An installed copy always needs
    // its original profile and must never fall back to another account.
    const portable = lstatSync(marker, { throwIfNoEntry: false });
    if (portable) {
      if (portable.isFile() && portable.size === 9 && readFileSync(marker, 'utf8') === 'portable\n' &&
          !lstatSync(profile, { throwIfNoEntry: false })) return;
      throw new Error('Invalid portable runtime');
    }
    const home = readFileSync(profile, 'utf8');
    if (isAbsolute(home) && !home.includes('\0')) return home;
  } catch (error) {
    // Source checkouts have no bundled runtime.
    if (error.code === 'ENOENT' && !existsSync(new URL('../runtime/', import.meta.url))) return;
  }
  throw new Error('The installed Codex profile path is missing or damaged. Reinstall Soft Landing with the intended CODEX_HOME.');
}

export function codexEnv(env = process.env) {
  const child = { ...env };
  const home = installedHome();
  for (const key of Object.keys(child)) {
    const name = process.platform === 'win32' ? key.toUpperCase() : key;
    if (name === 'OPENAI_API_KEY' || name === 'CODEX_API_KEY') delete child[key];
    if (home && name === 'CODEX_HOME') {
      if (child[key] && !sameDirectory(home, child[key])) {
        throw new Error('CODEX_HOME differs from this Soft Landing installation. Open the menu with the original profile or unset CODEX_HOME.');
      }
      delete child[key];
    }
  }
  if (home) child.CODEX_HOME = home;
  // Codex CLI scripts with an env-node shebang can use the bundled runtime.
  if (process.platform !== 'win32') child.PATH = [dirname(process.execPath), child.PATH].filter(Boolean).join(delimiter);
  return child;
}
