// The portable entry point never loads the installer. INSTALL reuses the
// same checks when it copies the release into its staging directory.
const { hash } = require('node:crypto');
const { constants, chmodSync, copyFileSync, lstatSync, mkdirSync, readdirSync, readFileSync } = require('node:fs');
const { dirname, join } = require('node:path');

const prefix = 'soft-landing/skills/soft-landing/';
const windows = process.platform === 'win32';
const executables = new Set(['app/runtime/node', 'app/soft-landing', 'app/Start-Soft-Landing.command']);
const portable = 'app/runtime/portable.txt';

function damaged(name) {
  throw new Error(`Missing or damaged file: ${name}. Extract the entire release ZIP into a new folder and try again.`);
}

function verifyFiles(stage) {
  const packageRoot = dirname(__dirname);
  let manifest;
  try {
    manifest = JSON.parse(readFileSync(join(packageRoot, 'CONTENTS.sha256.json'), 'utf8'));
  } catch { damaged('CONTENTS.sha256.json'); }
  const required = ['SKILL.md', 'agents/openai.yaml', 'app/package.json', 'app/src/cli.js', 'app/src/menu.js', 'app/src/profile.js',
    'references/managed.md', 'app/src/claude.js', 'app/src/claude-hooks.js',
    portable, ...(windows ? ['app/runtime/node.exe', 'app/Start-Soft-Landing.ps1'] : executables)];
  for (const name of required) if (!manifest?.[prefix + name]) damaged(name);

  for (const [path, digest] of Object.entries(manifest)) {
    if (!path.startsWith(prefix)) continue;
    const name = path.slice(prefix.length);
    if (name.split('/').some(part => !/^[\w.-]+$/.test(part) || part === '.' || part === '..')) damaged('CONTENTS.sha256.json');
    const source = join(packageRoot, path);
    if (!lstatSync(source, { throwIfNoEntry: false })?.isFile()) damaged(name);
    let file = source;
    if (stage && name !== portable) {
      file = join(stage, name);
      mkdirSync(dirname(file), { recursive: true });
      copyFileSync(source, file, constants.COPYFILE_EXCL);
      if (!windows && executables.has(name)) chmodSync(file, 0o755);
    }
    const contents = readFileSync(file);
    if (hash('sha256', contents) !== digest || (name === portable && contents.toString() !== 'portable\n')) damaged(name);
  }
  // The installed app only receives listed files. Check the same constraint
  // on modules loaded directly from the extracted download.
  if (!stage) {
    for (const file of readdirSync(join(packageRoot, prefix, 'app/src'))) {
      if (file.endsWith('.js') && !manifest[prefix + 'app/src/' + file]) damaged('app/src/' + file);
    }
  }
}

module.exports = { damaged, verifyFiles };

async function openMenu() {
  verifyFiles();
  try { await import('./skills/soft-landing/app/src/menu.js'); }
  catch (error) {
    if (error.code === 'ERR_MODULE_NOT_FOUND') damaged('app/src');
    throw error;
  }
}

if (require.main === module) openMenu().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
