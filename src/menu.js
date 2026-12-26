import { createInterface } from 'node:readline';
import { stdin, stdout } from 'node:process';
import { lstatSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { hash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { launchClaude } from './claude.js';
import { mcpConfig } from './mcp-config.js';
import { main, PreviewChanged, printSharePreview } from './cli.js';
import { defaults, loadConfig, thresholdConfig, weekdayFormatter } from './config.js';
import { lastActivity, listRuns } from './runs.js';
import { highlight, localTime, plain, shortGoal, statusLabel, taskPreview } from './terminal.js';
import { findCodex, version } from './environment.js';
import { projectFolder } from './inputs.js';
import { codexEnv } from './profile.js';
import { RunStore, inspectCheckpointFiles } from './store.js';

const unsafeInput = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/;
const readlineEdits = new Set(['a', 'b', 'd', 'e', 'f', 'k', 'l', 'n', 'p', 'u', 'w', 'y']);

async function ask(text, { multiline = false } = {}) {
  if (stdin.readableEnded) return null;
  const terminal = !!(stdin.isTTY && stdout.isTTY);
  const bracketedPaste = terminal && multiline && process.env.TERM !== 'dumb';
  const rl = createInterface({ input: stdin, output: stdout, terminal, prompt: text, crlfDelay: Infinity });
  const lines = [];
  let answer, pastedTail, invalid = false, pasting = false;
  let singleKey, typed, erased;
  function onData(chunk) {
    if (terminal) {
      singleKey = chunk.length === 1;
      typed = erased = false;
    }
    // Readline keeps an unfinished line private for redirected input.
    else if (answer !== undefined && !/[\r\n]$/.test(chunk)) invalid = true;
  }
  function onKey(character, key) {
    if (key.name === 'paste-start') pasting = true;
    else if (key.name === 'paste-end') {
      pasting = false;
      // Enter can arrive after the paste marker, completing a literal "." or "/cancel".
      pastedTail = rl.line;
    } else if (!pasting && singleKey && key.ctrl && readlineEdits.has(key.name)) return;
    else if (unsafeInput.test(key.sequence) && (pasting || (key.ctrl && !key.code) || !key.name || key.name === 'undefined')) invalid = true;
    else if (key.name === 'backspace' || key.name === 'delete' || (key.meta && key.name === 'd')) erased = true;
    else if (character && key.name !== 'return' && key.name !== 'enter') typed = true;
  }
  if (terminal) {
    stdin.prependListener('data', onData);
    stdin.on('keypress', onKey);
  } else stdin.on('data', onData);
  rl.on('SIGTSTP', () => rl.close());
  try {
    // Supporting terminals mark pasted text, so a literal dot inside it is safe.
    if (bracketedPaste) stdout.write('\x1b[?2004h');
    await new Promise(resolve => {
      rl.once('close', resolve);
      // A single paste can emit many lines before readline yields to the next question.
      rl.on('line', line => {
        const literal = pasting || line === pastedTail;
        pastedTail = undefined;
        // Keep fast corrections, but reject unmarked input that also submits
        // the edited answer in the same read (e.g. "n", Backspace, "y", Enter).
        if (answer !== undefined || unsafeInput.test(line) || (typed && erased)) invalid = true;
        typed = erased = false;
        if (!multiline) answer = line.trim();
        else if (!literal && line === '.') answer = lines.join('\n').trim();
        else if (!literal && line === '/cancel') answer = null;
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
  const cwd = projectFolder(raw);
  if (unsafeInput.test(cwd) || /[\r\n]/.test(cwd)) throw new Error('Please select a folder with a plain-text path.');
  return cwd;
}

function quotaPreview(config) {
  const policy = ({ warningRemaining, handoffRemaining }) => config.mode === 'pause'
    ? `pause at ${warningRemaining}%`
    : `warn at ${warningRemaining}%, pause at ${handoffRemaining}%`;
  const base = `Quota remaining: ${policy(config)}`;
  const profile = config.weekdayThresholds;
  if (!profile) return base;
  const day = weekdayFormatter(profile.timeZone).format(Date.now());
  const today = profile.days[day.toLowerCase()];
  const source = today ? 'weekday rule' : 'fallback';
  return `${base}\n5-hour window (${day}, ${profile.timeZone}, ${source}): ${policy(today || config)}`;
}

// A numeric pair can also name a relative path, including a broken symlink.
function matchesPath(answer) {
  try { return Boolean(lstatSync(answer, { throwIfNoEntry: false })); }
  catch (error) {
    if (error.code === 'ENOTDIR') return false;
    throw error;
  }
}

async function taskSettings({ allowFile = true } = {}) {
  console.log(`\nDefaults: warn at ${defaults.warningRemaining}% remaining and request a pause at ${defaults.handoffRemaining}%.`);
  while (true) {
    const answer = await ask('Warn/pause (e.g. 30/15)' + (allowFile ? ', JSON file path' : '') + ' or Enter for defaults: ');
    if (answer === null || answer === '/cancel') return;
    if (!answer) return { config: defaults };
    try {
      if (!allowFile || /^[+-]?\d[\d%+./ \t-]*$/.test(answer)) {
        const config = thresholdConfig(answer);
        if (allowFile && matchesPath(answer)) {
          throw new Error('That also names a path. Use the full file path or enter percentages like 30%/15%.');
        }
        return { config };
      }
      const file = pastedPath(answer);
      if (!file.trim()) throw new Error('Enter a JSON file path or press Enter for defaults.');
      return { file, config: loadConfig(file) };
    } catch (error) {
      console.error(plain(`\nNotice: ${error.message}\nTry again or type /cancel to go back.`));
    }
  }
}

function showCheckpoint(cwd, run, files = inspectCheckpointFiles(cwd, run.checkpoint)) {
  if (run.status === 'unreadable') throw new Error(run.error);
  console.log(taskPreview(run, files));
  return files;
}

async function showExample() {
  const cwd = mkdtempSync(join(tmpdir(), 'soft-landing-example-'));
  try {
    // Seed saved fingerprints directly. A normal checkpoint would also invoke Git.
    const store = new RunStore(cwd, 'example');
    store.save({
      id: store.id, status: 'paused', goal: 'Draft release notes.', lastTurnCheckpointSaved: true,
      tools: { review: { type: 'commandExecution', status: 'outcome-unknown', command: 'Review request' } },
      checkpoint: {
        at: new Date().toISOString(),
        completed: ['Saved the draft and outline.'],
        tests: ['Draft heading check passed.'],
        open: ['Finish the review.'],
        uncertain: ['The review request had no confirmation.'],
        nextStep: 'Check for reviews.',
        files: ['draft.md', 'outline.md'],
        actualState: { files: {
          'draft.md': { sha256: hash('sha256', '# Draft') },
          'outline.md': { sha256: hash('sha256', '# Outline') },
        } },
      },
    });
    writeFileSync(join(cwd, 'draft.md'), '# Edited draft');
    console.log('\nSimulated pause at 10% remaining. No account or model.\n');
    showCheckpoint(cwd, store.load());
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
  await ask('\nPress Enter to return to the menu: ');
}

async function chooseTask(runs) {
  const pageSize = Math.max(3, Math.min(8, Math.floor(((stdout.rows || 24) - 6) / 2)));
  let first = 0;
  while (true) {
    const width = (stdout.columns || 80) - 1;
    const compact = width < 40;
    const end = Math.min(first + pageSize, runs.length);
    const range = runs.length > pageSize ? `${first + 1}–${end} of ${runs.length}` : '';
    const heading = ['Saved tasks', 'Most recent first', range].filter(Boolean).join('   ·   ');
    const brief = ['Saved tasks', range].filter(Boolean).join(compact ? '\n' : '   ·   ');
    console.log('\n' + highlight(heading.length <= width ? heading : brief) + '\n');
    for (let i = first; i < end; i++) {
      const run = runs[i];
      const status = statusLabel(run.status);
      const number = String(i + 1);
      const prefix = compact ? '  ' : '  ' + status + ' | ';
      console.log(highlight(number, 'cyan') + prefix + shortGoal(run, width - number.length - prefix.length));
      const detail = compact ? status : localTime(lastActivity(run));
      const id = runs.length > 1 ? plain(run.id).slice(-8) : '';
      const info = [detail, id].filter(Boolean).join(compact ? ' · ' : '   ·   ');
      if (info) console.log('   ' + (info.length + 3 <= width ? info : shortGoal({ goal: detail }, width - 3)));
    }
    const next = end < runs.length ? 'n = next, ' : '';
    const previous = first ? 'p = previous, ' : '';
    const options = `${next}${previous}0 = back`;
    const prompt = `Task number (${options}): `;
    if (prompt.length > width) console.log(options.replaceAll(', ', '\n'));
    const answer = (await ask(prompt.length <= width ? prompt : 'Task number: '))?.toLowerCase();
    if (!answer || answer === '0') return;
    if (next && answer === 'n') { first += pageSize; continue; }
    if (previous && answer === 'p') { first -= pageSize; continue; }
    if (/^[1-9]\d*$/.test(answer) && runs[Number(answer) - 1]) return runs[Number(answer) - 1];
    console.error('Choose a number from the list.');
  }
}

async function savedTasks(cwd) {
  const runs = listRuns(cwd);
  if (!runs.length) {
    console.log('No tasks in this project yet. Choose 3 to start a Codex task.');
    return console.log('For Claude Code or OpenCode, connect with 7 and ask the agent to call save_checkpoint.');
  }
  const run = await chooseTask(runs);
  if (!run) return;
  console.log();
  const reviewedFiles = showCheckpoint(cwd, run);
  if (run.kind === 'portable') {
    console.log('Checkpoint ID: ' + plain(run.id));
    return;
  }
  console.log('\nVerify changes and unconfirmed actions before continuing.');
  const options = ['--cwd', cwd, '--run', run.id];
  const context = { menu: true, reviewed: run, reviewedFiles };
  while (true) {
    console.log();
    const action = (await ask('Resume this task? (y/N, q = quota, s = preview sharing): '))?.toLowerCase();
    if (action === 's') {
      if (run.checkpoint?.source !== 'agent') {
        console.log('This task has no agent checkpoint to share yet.');
        continue;
      }
      const args = printSharePreview(cwd, run.id);
      console.log('\nCheck for private details before connecting an agent. Choose a format to see settings.');
      return showMcpConfig({ cwd, args, id: run.id });
    }
    if (action === 'y') {
      try { return await main(['resume', ...options], context); }
      catch (error) {
        if (!(error instanceof PreviewChanged)) throw error;
        console.log('\n' + error.message + '\n');
        context.reviewedFiles = showCheckpoint(cwd, run, error.files);
        continue;
      }
    }
    if (action !== 'q') return;
    try { await main(['limits', ...options], context); }
    catch (error) { console.error(plain('Could not check live quota. ' + error.message)); }
  }
}

async function showMcpConfig({ cwd, args, id } = {}) {
  const choice = await ask('Agent (1 = Claude Code, 2 = OpenCode, Enter = back): ');
  if (!choice) return;
  if (!['1', '2'].includes(choice)) throw new Error('Choose 1 or 2.');
  const claude = choice === '1';
  const config = mcpConfig(claude ? 'claude' : 'opencode', cwd ?? await project(), args);
  const file = claude ? '.mcp.json' : 'opencode.json';
  console.log(`\nCopy into ${file} in this project. Merge with any existing settings.`);
  console.log('Keep local paths out of Git. No files or settings were changed.\n');
  console.log(JSON.stringify(config, null, 2));
  console.log('\nKeep this copy of Soft Landing in place. If you move or install it, generate new settings.');
  console.log('This connects the agent to all portable checkpoints in the selected project.');
  console.log('The agent may send notes and file checks to its model provider.');
  if (claude) console.log('Reopen Claude here, approve the server and check its status with claude mcp list.');
  else console.log('Reopen OpenCode here to load soft_landing from mcp.servers.');
  if (id) {
    console.log('This configuration also shares the Codex checkpoint you previewed. Later saves require a new preview.');
    console.log('Ask your agent to call review_checkpoint with ID ' + id + '.');
  } else {
    console.log('Ask your agent to call save_checkpoint with the goal, files, tests and next step.');
    console.log('Keep the returned ID. Use it with review_checkpoint in another session or review offline with 4.');
  }
  console.log('Checkpoints only. No quota monitoring or automatic pause.');
  await ask('\nPress Enter to return to the menu: ');
}

async function openClaude() {
  const cwd = await project();
  const session = await ask('Claude session ID to resume (Enter = new session): ');
  if (session === null || session === '/cancel') return;
  const settings = await taskSettings({ allowFile: false });
  if (!settings) return;
  console.log(`\nProject: ${cwd}\n${quotaPreview(settings.config)}`);
  console.log('Claude uses your account and can read portable checkpoints here.');
  console.log('Soft Landing replaces the status line for this session. No automatic pause without recent quota data.');
  if ((await ask('Open Claude Code? (y/N): '))?.toLowerCase() !== 'y') return;
  await launchClaude(cwd, settings.config, session || undefined);
}

const options = [
  '1  Check setup (Codex)', '2  Show live quota (defaults)', '',
  '3  Start a new task (Codex)', '4  View or resume a saved task', '',
  '5  Sign in with ChatGPT', '6  View a paused example (offline)',
  '7  Connect Claude Code or OpenCode (MCP)',
  ...(process.platform !== 'win32' ? ['8  Run Claude Code with quota monitoring (preview)'] : []),
  '', '0  Exit',
];
const menu = options.map(line => line && '  ' + highlight(line[0], ['bold', 'cyan']) + line.slice(1)).join('\n');
console.log(`\n  ${highlight('SOFT LANDING')}   ${version}\n  Start a Codex task or connect another coding agent.`);
while (true) {
  console.log('\n' + menu + '\n');
  const choice = await ask('  Choose: ');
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
      const settings = await taskSettings();
      if (!settings) continue;
      const { file, config } = settings;
      console.log(`\nProject: ${cwd}`);
      if (file) console.log(`Configuration: ${file}`);
      console.log(quotaPreview(config));
      console.log(`Task:\n  ${prompt.replaceAll('\n', '\n  ')}\n`);
      const access = config.sandbox === 'read-only' ? 'runs in a read-only sandbox' : 'can edit project files';
      console.log(`This task uses your Codex quota and ${access}.\nKeep this window open. Ctrl+C requests an orderly pause.`);
      if ((await ask('Start this task? (y/N): '))?.toLowerCase() !== 'y') continue;
      await main(['start', '--cwd', cwd, `--prompt=${prompt}`], { menu: true, reviewedConfig: config });
    } else if (choice === '4') {
      await savedTasks(await project());
    } else if (choice === '5') {
      const code = await new Promise((resolve, reject) => {
        const env = codexEnv();
        const child = spawn(findCodex(), ['login'], { stdio: 'inherit', windowsHide: true, env });
        child.on('error', reject); child.on('exit', resolve);
      });
      if (code !== 0) throw new Error('Sign-in did not complete. Please try again.');
      await main(['doctor']);
    } else if (choice === '6') await showExample();
    else if (choice === '7') await showMcpConfig();
    else if (choice === '8' && process.platform !== 'win32') await openClaude();
    else console.log('Please choose a number from the menu.');
  } catch (error) { console.error(plain(`\nNotice: ${error.message}`)); }
}
