import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { checkpointTools } from '#app/portable.js';

const windowsOnly = { skip: process.platform !== 'win32' };

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'soft landing powershell '));
  t.after(() => rmSync(root, { force: true, recursive: true, maxRetries: 3 }));
  const checkout = join(root, "Soft Landing [test] $work O'Brien 東京");
  mkdirSync(checkout);
  for (const name of ['soft-landing.ps1', 'src/cli.js', 'package.json',
    'skills/soft-landing/app/src', 'skills/soft-landing/app/package.json']) {
    cpSync(new URL('../' + name, import.meta.url), join(checkout, name), { recursive: true });
  }
  const script = join(checkout, 'soft-landing.ps1');
  const project = join(root, 'Dossier & résumé');
  mkdirSync(project);
  const notes = { goal: "Review $draft in 東京 🪂", files: ['Résumé 中文.md'], nextStep: "Check O'Brien’s edits" };
  writeFileSync(join(project, notes.files[0]), 'Draft');
  const shell = join(process.env.SystemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe');
  // Keep the OS installation paths PowerShell uses for command discovery,
  // but no personal settings, API keys or user modules.
  const system = ['ALLUSERSPROFILE', 'CommonProgramFiles', 'CommonProgramFiles(x86)',
    'ComSpec', 'NUMBER_OF_PROCESSORS', 'OS', 'PATHEXT', 'PROCESSOR_ARCHITECTURE',
    'ProgramData', 'ProgramFiles', 'ProgramFiles(x86)', 'ProgramW6432', 'SystemDrive', 'SystemRoot', 'windir'];
  const env = {
    ...Object.fromEntries(system.map(key => [key, process.env[key]])),
    PSModulePath: join(dirname(shell), 'Modules'), HOME: root, USERPROFILE: root,
    APPDATA: join(root, 'AppData/Roaming'), LOCALAPPDATA: join(root, 'AppData/Local'),
    PATH: [dirname(process.execPath), join(process.env.SystemRoot, 'System32'), dirname(shell)].join(delimiter),
    TMP: root, TEMP: root, CODEX_HOME: root, CODEX_BIN: join(root, 'absent.exe'),
    TEST_SCRIPT: script, TEST_CLI: join(checkout, 'skills/soft-landing/app/src/cli.js'),
    TEST_PROJECT: project, TEST_NOTES: join(root, 'notes.json'),
  };
  for (const dir of [env.APPDATA, env.LOCALAPPDATA]) mkdirSync(dir, { recursive: true });
  function run(args, input, expected = 0) {
    const start = Date.now();
    // Match a terminal launch. On legacy PowerShell a hidden console can
    // change how a nested native command inherits the standard handles.
    const result = spawnSync(shell, ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', ...args], {
      cwd: root, env, input: input ?? '', encoding: 'utf8', timeout: 60000,
    });
    t.diagnostic(`PowerShell ${args[0]} · exit ${result.status} in ${Date.now() - start} ms`);
    if (result.error) assert.fail([result.error.message, result.stdout, result.stderr].join('\n'));
    assert.equal(result.status, expected, result.stderr);
    return result;
  }
  function checkSave(output) {
    const { id, uncheckedCount } = JSON.parse(output);
    // Read through the offline API so console output encoding cannot mask a bad save.
    const review = JSON.parse(checkpointTools(project).call('review_checkpoint', { id }));
    assert.equal(review.checkpoint.goal, notes.goal);
    assert.equal(review.checkpoint.nextStep, notes.nextStep);
    assert.equal(uncheckedCount, 0);
    assert.deepEqual(review.files, [{ file: notes.files[0], status: 'unchanged' }]);
  }
  return { run, script, project, notes, file: env.TEST_NOTES, checkSave };
}

test('the standalone skill accepts a UTF-8 here-string from Windows PowerShell', windowsOnly, t => {
  const { run, notes, checkSave } = fixture(t);
  // Match SKILL.md, including the scoped encoding change. Only the fixture
  // text is interpolated, and a single-quoted here-string keeps $draft literal.
  const command = `
    $OutputEncoding = [Text.Encoding]::ASCII
    & {
      $OutputEncoding = [Text.UTF8Encoding]::new($false)
      @'
${JSON.stringify(notes, null, 2)}
'@ | node.exe $env:TEST_CLI save --cwd $env:TEST_PROJECT --json
    }
    if ($OutputEncoding.CodePage -ne 20127) { exit 99 }
    exit $LASTEXITCODE`;
  checkSave(run(['-EncodedCommand', Buffer.from(command, 'utf16le').toString('base64')]).stdout);
});

test('Windows PowerShell forwards piped text in UTF-8 without changing the caller encoding', windowsOnly, t => {
  const { run, notes, file, checkSave } = fixture(t);
  // Keep the command ASCII and decode the fixture explicitly, independent of the console code page.
  const command = (source = '[IO.File]::ReadAllText($env:TEST_NOTES, [Text.Encoding]::UTF8)') => ['-Command', `
    $OutputEncoding = [Text.Encoding]::ASCII
    ${source} | & $env:TEST_SCRIPT save --json --cwd $env:TEST_PROJECT
    $code = $LASTEXITCODE
    if ($OutputEncoding.CodePage -ne 20127) { exit 99 }
    exit $code`];
  writeFileSync(file, JSON.stringify(notes, null, 2));
  checkSave(run(command()).stdout);
  checkSave(run(command('Get-Content -LiteralPath $env:TEST_NOTES -Encoding UTF8')).stdout);
  writeFileSync(file, 'invalid');
  assert.match(run(command(), '', 1).stderr, /JSON object/);
});

test('Windows PowerShell leaves raw stdin and the CLI exit code intact without a pipeline', windowsOnly, t => {
  const { run, notes, script, project, checkSave } = fixture(t);
  assert.match(run(['-File', script, '--version']).stdout, /^\d+\.\d+\./);
  checkSave(run(['-File', script, 'save', '--json', '--cwd', project], JSON.stringify(notes)).stdout);
  const result = run(['-File', script, 'doctor', '--json'], '', 2);
  assert.equal(JSON.parse(result.stdout).ok, false);
});
