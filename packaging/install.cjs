// Run by install.sh or install.ps1 with the checksum-checked bundled runtime.
// The manifest detects incomplete extraction and damage.
const { hash } = require('node:crypto');
const { constants, chmodSync, copyFileSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } = require('node:fs');
const { homedir } = require('node:os');
const { dirname, isAbsolute, join, resolve } = require('node:path');

const prefix = 'soft-landing/skills/soft-landing/';
const windows = process.platform === 'win32';
const executables = new Set(['app/runtime/node', 'app/soft-landing', 'app/Start-Soft-Landing.command']);

function damaged(name) {
  throw new Error(`Missing or damaged file: ${name}. Extract the entire release ZIP into a new folder and try again.`);
}

function install(root) {
  if (!root || !isAbsolute(root)) throw new Error('The skill folder must be an absolute path.');
  const home = process.env.CODEX_HOME || join(homedir(), '.codex');
  if (!isAbsolute(home)) throw new Error('CODEX_HOME must be an absolute path.');
  const target = resolve(root, 'soft-landing');
  function checkTarget() {
    // Includes dangling links. Never move a staging folder inside an existing skill.
    if (lstatSync(target, { throwIfNoEntry: false })) {
      throw new Error(`Already installed or folder in use: ${target}\nNothing was overwritten. To update, stop active tasks, move the old folder outside skills and remove the old desktop launcher. Then run the installer again.`);
    }
  }
  checkTarget();

  const packageRoot = dirname(__dirname);
  let manifest;
  try {
    manifest = JSON.parse(readFileSync(join(packageRoot, 'CONTENTS.sha256.json'), 'utf8'));
  } catch { damaged('CONTENTS.sha256.json'); }
  const required = ['SKILL.md', 'agents/openai.yaml', 'app/package.json', 'app/src/cli.js', 'app/src/menu.js', 'app/src/profile.js',
    ...(windows ? ['app/runtime/node.exe', 'app/Start-Soft-Landing.ps1'] : executables)];
  for (const name of required) if (!manifest?.[prefix + name]) damaged(name);

  mkdirSync(root, { recursive: true });
  const stage = mkdtempSync(join(root, '.soft-landing-install-'));
  try {
    // Copy only the listed skill files. Finder metadata and local files stay in the download.
    for (const [path, digest] of Object.entries(manifest)) {
      if (!path.startsWith(prefix)) continue;
      const name = path.slice(prefix.length);
      if (name.split('/').some(part => !/^[\w.-]+$/.test(part) || part === '.' || part === '..')) damaged('CONTENTS.sha256.json');
      const source = join(packageRoot, path);
      if (!lstatSync(source, { throwIfNoEntry: false })?.isFile()) damaged(name);
      const destination = join(stage, name);
      mkdirSync(dirname(destination), { recursive: true });
      copyFileSync(source, destination, constants.COPYFILE_EXCL);
      if (hash('sha256', readFileSync(destination)) !== digest) damaged(name);
      if (!windows && executables.has(name)) chmodSync(destination, 0o755);
    }
    // Desktop launches may not inherit the installer's environment. Store only
    // the profile directory, never credentials. A custom skill root can precede setup.
    let profile;
    try { profile = realpathSync.native(home); }
    catch (error) { if (error.code !== 'ENOENT') throw error; profile = resolve(home); }
    writeFileSync(join(stage, 'app/runtime/codex-home.txt'), profile, { flag: 'wx', mode: 0o600 });
    const { version } = JSON.parse(readFileSync(join(stage, 'app/package.json'), 'utf8'));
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
