// Run by install.sh or install.ps1 with the checksum-checked bundled runtime.
const { spawnSync } = require('node:child_process');
const { lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } = require('node:fs');
const { homedir } = require('node:os');
const { basename, dirname, isAbsolute, join } = require('node:path');
const { damaged, verifyFiles } = require('./open.cjs');

// On POSIX a link followed by ".." refers to the target's parent. Resolve
// the existing prefix before joining paths. A custom skill root can precede
// profile setup, so leave a missing profile directory uncreated.
function destination(path, label) {
  const missing = [];
  for (;;) {
    try {
      const directory = realpathSync.native(path);
      if (!lstatSync(directory).isDirectory()) throw new Error(`${label} must name a folder.`);
      return join(directory, ...missing.reverse());
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
    const parent = dirname(path);
    if (parent === path || basename(path) === '..' || lstatSync(path, { throwIfNoEntry: false })) {
      throw new Error(`Cannot resolve ${label}. Check for broken links or missing folders before "..".`);
    }
    missing.push(basename(path));
    path = parent;
  }
}

function install(root) {
  if (!root || !isAbsolute(root)) throw new Error('The skill folder must be an absolute path.');
  const home = process.env.CODEX_HOME || join(homedir(), '.codex');
  if (!isAbsolute(home)) throw new Error('CODEX_HOME must be an absolute path.');
  const profile = destination(home, 'CODEX_HOME');
  root = destination(root, 'the skill folder');
  const target = join(root, 'soft-landing');
  function checkTarget() {
    // Includes dangling links. Never move a staging folder inside an existing skill.
    if (lstatSync(target, { throwIfNoEntry: false })) {
      throw new Error(`Already installed or folder in use: ${target}\nNothing was overwritten. To update, stop active tasks, move the old folder outside skills and remove the old desktop launcher. Then run the installer again.`);
    }
  }
  checkTarget();

  mkdirSync(root, { recursive: true });
  const stage = mkdtempSync(join(root, '.soft-landing-install-'));
  try {
    verifyFiles(stage);
    // Desktop launches may not inherit the installer's environment. Store only
    // the profile directory, never credentials.
    writeFileSync(join(stage, 'app/runtime/codex-home.txt'), profile, { flag: 'wx', mode: 0o600 });
    // A consistent manifest can still omit a dependency. The menu imports
    // the CLI too. Start it and exit offline before publishing the installation.
    const { version } = JSON.parse(readFileSync(join(stage, 'app/package.json'), 'utf8'));
    const check = spawnSync(process.execPath, [join(stage, 'app/src/menu.js')],
      { input: '0\n', encoding: 'utf8', windowsHide: true, timeout: 15000 });
    if (!version || check.status !== 0 || !check.stdout.includes(version)) damaged('app/src');
    checkTarget();
    renameSync(stage, target);
    return { version, target };
  } catch (error) {
    rmSync(stage, { recursive: true, force: true });
    throw error;
  }
}

try {
  const { version, target } = install(process.argv[2]);
  console.log(`Installed Soft Landing ${version} in ${target}`);
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
