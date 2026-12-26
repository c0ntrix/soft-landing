import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { delimiter, dirname, isAbsolute, relative } from 'node:path';

function sameHome(expected, actual) {
  if (![expected, actual].every(path => typeof path === 'string' && isAbsolute(path))) return false;
  if (!relative(expected, actual)) return true;
  // macOS aliases /var to /private/var. Windows shortcuts can use 8.3 paths.
  try { return !relative(realpathSync.native(expected), realpathSync.native(actual)); }
  catch { return false; }
}

export function assertSameHome(expected, actual) {
  if (expected && !sameHome(expected, actual)) {
    throw new Error('Codex could not confirm the original profile for this task. Reopen it with the same CODEX_HOME.');
  }
}

// Read only when starting Codex. Offline status and examples need no profile.
function installedHome() {
  try {
    const home = readFileSync(new URL('../runtime/codex-home.txt', import.meta.url), 'utf8');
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
      if (child[key] && !sameHome(home, child[key])) {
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
