import { createInterface } from 'node:readline';
import { stdin, stdout } from 'node:process';
import { mkdtempSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { hash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { dirname, delimiter, join } from 'node:path';
import { spawn } from 'node:child_process';
import { main } from './cli.js';
import { formatRunFiles, formatRunSummary, listRuns } from './runs.js';
import { localTime, plain, statusLabel } from './terminal.js';
import { findCodex, version } from './environment.js';
import { RunStore } from './store.js';

const unsafeInput = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/;

async function ask(text, { multiline = false } = {}) {
  if (stdin.readableEnded) return null;
  const terminal = !!(stdin.isTTY && stdout.isTTY);
  const bracketedPaste = terminal && multiline && process.env.TERM !== 'dumb';
  const rl = createInterface({ input: stdin, output: stdout, terminal, prompt: text, crlfDelay: Infinity });
  const lines = [];
  let answer, invalid = false, pasting = false;
  // Readline keeps an unfinished line private for redirected input.
  function onData(chunk) {
    if (answer !== undefined && !/[\r\n]$/.test(chunk)) invalid = true;
  }
  function onKey(_, key) {
    if (key.name === 'paste-start') pasting = true;
    else if (key.name === 'paste-end') pasting = false;
    else if (unsafeInput.test(key.sequence) && (pasting || (key.ctrl && !key.code) || !key.name || key.name === 'undefined')) invalid = true;
  }
  if (terminal) stdin.on('keypress', onKey);
  else stdin.on('data', onData);
  rl.on('SIGTSTP', () => rl.close());
  try {
    // Supporting terminals mark pasted text, so a literal dot inside it is safe.
    if (bracketedPaste) stdout.write('\x1b[?2004h');
    await new Promise(resolve => {
      rl.once('close', resolve);
      // A single paste can emit many lines before readline yields to the next question.
      rl.on('line', line => {
        if (answer !== undefined || unsafeInput.test(line)) invalid = true;
        if (!multiline) answer = line.trim();
        else if (!pasting && line === '.') answer = lines.join('\n').trim();
        else if (!pasting && line === '/cancel') answer = null;
        else {
          lines.push(line);
          rl.setPrompt('');
          return;
        }
        resolve();
      });
      rl.prompt();
    });
    if (rl.closed || stdin.readableEnded) return null;
    if (invalid || rl.line || pasting) {
      console.error('\nNotice: Unexpected input. Use plain text and answer one prompt at a time.');
      return null;
    }
    return answer;
  } finally {
    if (bracketedPaste) stdout.write('\x1b[?2004l');
    stdin.off('keypress', onKey);
    stdin.off('data', onData);
    rl.close();
  }
}

function pastedPath(value) {
  if (!value) return value;
  if (value.startsWith('"') && value.endsWith('"')) return value.slice(1, -1);
  if (value.startsWith("'") && value.endsWith("'")) {
    return value.slice(1, -1).replace(/'\\''|'"'"'|''/g, "'");
  }
  // Terminal on macOS escapes shell punctuation when a folder is dragged in.
  return value.startsWith('/') ? value.replace(/\\([\\ "'$&()*;<>?{}\[\]`!#|~])/g, '$1') : value;
}

async function project() {
  const raw = pastedPath(await ask('Project folder (paste its full path): '));
  if (!raw) throw new Error('No project folder was provided.');
  const cwd = realpathSync(raw);
  if (unsafeInput.test(cwd) || /[\r\n]/.test(cwd)) throw new Error('Please select a folder with a plain-text path.');
  if (!statSync(cwd).isDirectory()) throw new Error('Please select a folder.');
  return cwd;
}

function showCheckpoint(cwd, run) {
  if (run.status === 'unreadable') throw new Error(run.error);
  console.log(plain(formatRunSummary(run) + '\n\n' + formatRunFiles(cwd, run)));
}

async function showExample() {
  const cwd = mkdtempSync(join(tmpdir(), 'soft-landing-example-'));
  try {
    // Seed saved fingerprints directly. A normal checkpoint would also invoke Git.
    const store = new RunStore(cwd, 'example');
    store.save({
      id: store.id, status: 'paused', goal: 'Draft release notes.', lastTurnCheckpointSaved: true,
      tools: { review: { type: 'commandExecution', status: 'outcome-unknown', command: 'request a review' } },
      checkpoint: {
        at: new Date().toISOString(),
        completed: ['Saved the draft and outline.'],
        tests: ['Draft heading check passed.'],
        open: ['Finish the review.'],
        uncertain: ['The review request had no confirmation.'],
        nextStep: 'Check for an existing review before requesting another.',
        files: ['draft.md', 'outline.md'],
        actualState: { files: {
          'draft.md': { sha256: hash('sha256', '# Draft') },
          'outline.md': { sha256: hash('sha256', '# Outline') },
        } },
      },
    });
    writeFileSync(join(cwd, 'draft.md'), '# Edited draft');
    console.log('\nSimulated pause at 10% remaining. No account or model.');
    showCheckpoint(cwd, store.load());
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
  await ask('\nPress Enter to return to the menu: ');
}

async function savedTasks(cwd) {
  const runs = listRuns(cwd);
  if (!runs.length) return console.log('No tasks in this project yet. Choose 3 to start one.');
  console.log('\nSaved tasks   ·   Most recent first\n');
  runs.forEach((run, i) => {
    const goal = plain(run.goal || run.error || run.id).replace(/\s+/g, ' ').trim();
    const date = localTime(run.createdAt);
    console.log(`${i + 1}  ${statusLabel(run.status)} | ${goal.slice(0, 100)}${goal.length > 100 ? '…' : ''}`);
    if (date) console.log('   ' + date);
  });
  const selected = Number(await ask('Task number (0 = back): '));
  if (selected === 0) return;
  const run = runs[selected - 1];
  if (!Number.isInteger(selected) || !run) throw new Error('That number is not in the list.');
  console.log();
  showCheckpoint(cwd, run);
  const options = ['--cwd', cwd, '--run', run.id];
  const context = { menu: true, reviewed: run };
  while (true) {
    console.log();
    const action = (await ask('Resume this task now? (y/N, q = check live quota only): '))?.toLowerCase();
    if (action === 'q') await main(['limits', ...options], context);
    else if (action === 'y') return main(['resume', ...options], context);
    else return;
  }
}

console.log(`\nSOFT LANDING   ${version}\nOnly tasks started through Soft Landing are managed.`);
while (true) {
  console.log('\n  1  Check setup\n  2  Show live quota (defaults)\n\n  3  Start a new task\n  4  View or resume a saved task\n\n  5  Sign in with ChatGPT\n  6  View a paused example (offline)\n  0  Exit\n');
  const choice = await ask('Choose: ');
  if (choice === null || choice === '0') { process.exitCode = 0; break; }
  process.exitCode = 0;
  try {
    if (choice === '1') await main(['doctor'], { menu: true });
    else if (choice === '2') await main(['limits'], { menu: true });
    else if (choice === '3') {
      const cwd = await project();
      console.log('Type or paste one or more lines. Finish with . on its own line, or /cancel to go back.');
      const prompt = await ask('What should Codex do in this project? ', { multiline: true });
      if (prompt === null) continue;
      if (!prompt) throw new Error('Please enter a task.');
      const config = pastedPath(await ask('Configuration JSON file (full path, Enter for defaults): '));
      if (config === null) continue;
      console.log(`\nProject: ${cwd}\nConfiguration: ${config || 'defaults'}\nTask:\n  ${prompt.replaceAll('\n', '\n  ')}\n`);
      console.log('This task uses your Codex quota and can edit project files.\nKeep this window open. Ctrl+C requests an orderly pause.');
      if ((await ask('Start this task? (y/N): '))?.toLowerCase() !== 'y') continue;
      const args = ['start', '--cwd', cwd, `--prompt=${prompt}`];
      if (config) args.push('--config', config);
      await main(args, { menu: true });
    } else if (choice === '4') {
      await savedTasks(await project());
    } else if (choice === '5') {
      const code = await new Promise((resolve, reject) => {
        const env = { ...process.env };
        if (process.platform !== 'win32') env.PATH = dirname(process.execPath) + delimiter + (env.PATH || '');
        const child = spawn(findCodex(), ['login'], { stdio: 'inherit', windowsHide: true, env });
        child.on('error', reject); child.on('exit', resolve);
      });
      if (code !== 0) throw new Error('Sign-in did not complete. Please try again.');
      await main(['doctor']);
    } else if (choice === '6') await showExample();
    else console.log('Please choose a number from the menu.');
  } catch (error) { console.error(plain(`\nNotice: ${error.message}`)); }
}
