import { stdout } from 'node:process';
import { existsSync, lstatSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { hash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { ask, confirm, discardInputWhile, unsafeInput } from './menu-input.js';
import { claudeSessionProblem, hookLimitNotice, launchClaude } from './claude.js';
import { mcpSetup } from './mcp-config.js';
import { canReviewPortable } from './portable.js';
import { main, PreviewChanged, printSharePreview } from './cli.js';
import { defaults, loadConfig, thresholdConfig, validateConfig } from './config.js';
import { listRuns, taskHeading } from './runs.js';
import { highlight, localTime, plain, quotaPreview, shortGoal, statusLabel, taskPreview } from './terminal.js';
import { findCodex, spawnAgent, version } from './environment.js';
import { bindProject } from './inputs.js';
import { codexEnv, sameWorkspace } from './profile.js';
import { RunStore, inspectCheckpointFiles } from './store.js';

function runCodex(args, context = {}) {
  if (args[0] === 'doctor') console.log('Checking setup… Press Ctrl+C to cancel.');
  if (args[0] === 'limits') console.log('Checking live quota… Press Ctrl+C to cancel.');
  return discardInputWhile(() => main(args, { ...context, menu: true }));
}

function pastedPath(input) {
  const value = input?.trim();
  if (!value) return value;
  if (value.startsWith('"') && value.endsWith('"')) return value.slice(1, -1);
  if (value.startsWith("'") && value.endsWith("'")) {
    return value.slice(1, -1).replace(/'\\''|'"'"'|''/g, "'");
  }
  if (!value.startsWith('/') || process.platform === 'win32') return value;
  // Terminal escapes shell punctuation and may add a trailing space.
  // Either spelling can also be the literal name of a different folder.
  const dragged = value.replace(/\\([\\ "'$&()*;<>?{}\[\]`!#|~])/g, '$1');
  if (input === dragged) return input;
  const candidates = [...new Set([input, value, dragged])].filter(matchesPath);
  if (candidates.length > 1) throw new Error('That matches multiple paths. Put the exact path in double quotes.');
  return candidates[0] ?? dragged;
}

async function project({ allowBack = false } = {}) {
  const raw = pastedPath(await ask('Project folder (paste its full path): ', { trim: false }));
  if (!raw && allowBack) return;
  if (!raw) throw new Error('No project folder was provided.');
  const selected = bindProject(raw);
  if (unsafeInput.test(selected.cwd) || /[\r\n]/.test(selected.cwd)) throw new Error('Please select a folder with a plain-text path.');
  return selected;
}

function checkedFolder(selected) {
  if (!selected.unchanged()) throw new Error('The project folder changed or is unavailable. Select it again.');
  return selected.cwd;
}

function accessNotice(config) {
  const access = config.sandbox === 'read-only' ? 'runs in a read-only sandbox' : 'can edit project files';
  return `This task uses your Codex quota and ${access}.`;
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
    const input = await ask('Warn/pause (e.g. 30/15)' + (allowFile ? ', JSON file path' : '') + ' or Enter for defaults: ', { trim: false });
    const answer = input?.trim();
    if (input === null || answer === '/cancel') return;
    if (!answer) return { config: defaults };
    try {
      if (!allowFile || /^[+-]?\d[\d%+./ \t-]*$/.test(answer)) {
        const config = thresholdConfig(answer);
        if (allowFile && matchesPath(answer)) {
          throw new Error('That also names a path. Use the full file path or enter percentages like 30%/15%.');
        }
        return { config };
      }
      const file = pastedPath(input);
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
  if (run.kind !== 'portable' && run.config && Object.keys(run.config).length) {
    try {
      const config = validateConfig(run.config);
      console.log('\n' + quotaPreview(config, 'Saved thresholds'));
      console.log(accessNotice(config));
    } catch { console.log('Saved settings are invalid. Review the configuration before resuming.'); }
  }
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
        completed: ['Saved draft and outline.'],
        tests: ['Draft heading passed.'],
        nextStep: 'Request a review.',
        files: ['draft.md', 'outline.md'],
        actualState: { files: {
          'draft.md': { sha256: hash('sha256', '# Draft') },
          'outline.md': { sha256: hash('sha256', '# Outline') },
        } },
      },
    });
    writeFileSync(join(cwd, 'draft.md'), '# Edited draft');
    console.log('\nSimulated pause · 10% quota left');
    showCheckpoint(cwd, store.load());
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
  const choice = await ask('\nOffline demo · r receipt / Enter back: ');
  if (choice?.toLowerCase() === 'r') {
    console.log('\nSimulated receipt #42 · Review queued.');
    console.log('The request went through. Skip it.');
    console.log('Keep the draft edit. Check the outline.');
    console.log('\nFor a real task, check the receipt');
    console.log('yourself. In 4, press a to tell Codex');
    console.log('what you found before resuming.');
    await ask('\nOffline example · Enter to return: ');
  }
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
      const detail = compact ? status : localTime(run.at);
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
    const index = Number(answer) - 1;
    if (/^[1-9]\d*$/.test(answer) && index >= first && index < end) return runs[index];
    console.error('Choose a number shown on this page.');
  }
}

// Only the extracted ZIP has an INSTALL launcher. Don't read the Codex profile for offline help.
const portableZip = existsSync(new URL('../runtime/portable.txt', import.meta.url));
const installer = process.platform === 'win32' ? 'INSTALL.cmd' : 'INSTALL.command';

function showChatHelp({ firstPrompt = false } = {}) {
  console.log('  With the skill in your current chat');
  if (firstPrompt) {
    console.log('    Use Soft Landing.');
    console.log('    Save my place at each milestone.');
  } else console.log('    Soft Landing, save my place.');
  if (portableZip) console.log(`  ${installer} adds the Codex skill.`);
}

async function savedTasks(folder) {
  const { cwd } = folder;
  const runs = listRuns(cwd, { select: taskHeading });
  if (!runs.length) {
    console.log('No tasks in this project yet.');
    showChatHelp();
    console.log('  Install the skill separately for');
    return console.log('  Claude Code, OpenCode or Gemini CLI.');
  }
  const selected = await chooseTask(runs);
  if (!selected) return;
  // The controller may have saved a new checkpoint while the list was open.
  const run = new RunStore(checkedFolder(folder), selected.id).load();
  console.log();
  const reviewedFiles = showCheckpoint(cwd, run);
  const moved = run.cwd && !sameWorkspace(run.cwd, cwd);
  if (moved || run.kind === 'portable') {
    console.log('Project: ' + cwd);
    if (moved || !canReviewPortable(cwd, run)) {
      if (run.kind === 'portable') console.log('Save ID: ' + plain(run.id));
      console.log('Offline review only.');
      console.log(moved ? 'Open the original project folder\nto continue or share this task.' : 'These notes cannot be shared.');
    } else {
      console.log('Copy to a chat in the same project');
      console.log('  Use Soft Landing. Review this save.');
      console.log('  ' + plain(run.id));
      console.log('  Check files and unconfirmed actions.');
      console.log('  Report what changed, then stop.');
      console.log('Or use review_checkpoint via MCP.');
    }
    return ask('\nPress Enter to return to the menu: ');
  }
  console.log('\nVerify changes and unconfirmed actions before continuing.');
  const options = ['--cwd', cwd, '--run', run.id];
  const context = { reviewed: run, reviewedFiles };
  const share = run.checkpoint?.source === 'agent';
  let note = '';
  while (true) {
    console.log('\nProject: ' + cwd + '\nTask ID: ' + run.id);
    if (share) console.log('Press s to preview sharing this save.');
    if (note) console.log('Draft note for Codex: ' + plain(note));
    console.log(note ? 'Press a to edit or clear the note.' : 'Press a to add a note for Codex.');
    const action = await confirm('Resume this task? (y/N, q = quota): ', share ? ['q', 'a', 's'] : ['q', 'a']);
    if (!action) return;
    checkedFolder(folder);
    if (action === 'a') {
      console.log('Enter clears the draft. /cancel returns to the menu.');
      note = await ask('Note for Codex (one line): ');
      if (note === null || note === '/cancel') return;
      continue;
    }
    if (action === 's') {
      const args = printSharePreview(cwd, run.id);
      console.log('\nCheck for private details before connecting an agent. Choose a format to see settings.');
      if (await showMcpConfig({ folder, args, id: run.id })) return;
      continue;
    }
    if (action === 'y') {
      const args = ['resume', ...options];
      if (note) args.push(`--prompt=${note}`);
      try { return await runCodex(args, context); }
      catch (error) {
        if (!(error instanceof PreviewChanged)) throw error;
        console.log('\n' + error.message + '\n');
        context.reviewedFiles = showCheckpoint(cwd, run, error.files);
        continue;
      }
    }
    if (action !== 'q') return;
    try { await runCodex(['limits', ...options], context); }
    catch (error) { console.error(plain('Could not check live quota. ' + error.message)); }
  }
}

async function showMcpConfig({ folder, args, id } = {}) {
  if (!id) console.log('Portable saves only. To share a Codex save, use 4 and press s.');
  const choice = await ask('Agent (1 = Claude Code, 2 = OpenCode, Enter = back): ');
  if (!choice) return;
  if (!['1', '2'].includes(choice)) throw new Error('Choose 1 or 2.');
  const cwd = checkedFolder(folder ?? await project());
  const { file, config, reconnect } = mcpSetup(choice === '1' ? 'claude' : 'opencode', cwd, args);
  console.log('\nCopy into ' + join(cwd, file));
  console.log('Merge with any existing settings. Check the project path before connecting.');
  console.log('Keep local paths out of Git. No files or settings were changed.\n');
  console.log(JSON.stringify(config, null, 2));
  console.log('\nKeep this copy of Soft Landing in place. If you move or install it, generate new settings.');
  console.log('The agent can read all portable saves in this project.');
  console.log('The agent may send notes and file checks to its model provider.');
  console.log(reconnect);
  if (id) {
    console.log('This also shares the Codex save you previewed. Later saves require a new preview.');
    console.log('Ask your agent to call review_checkpoint with ID ' + id + '.');
  } else {
    console.log('Ask your agent to call save_checkpoint with the goal, files, tests and next step.');
    console.log('Keep the returned ID. Use it with review_checkpoint in another session or review offline with 4.');
  }
  console.log('Saves only. No quota monitoring or automatic pause.');
  await ask('\nPress Enter to return to the menu: ');
  return true;
}

async function openClaude() {
  console.log('With the Soft Landing plugin enabled,');
  console.log('open Claude Code normally. Option 8');
  console.log('can add a second quota monitor.');
  console.log('Press Enter to go back.');
  const folder = await project({ allowBack: true });
  if (!folder) return;
  const { cwd } = folder;
  let session;
  while (true) {
    session = await ask('Claude session ID to resume (Enter = new session): ');
    if (session === null || session === '/cancel') return;
    const problem = session && claudeSessionProblem(checkedFolder(folder), session);
    if (!problem) break;
    console.error(problem + ' Type /cancel to go back.');
  }
  const settings = await taskSettings({ allowFile: false });
  if (!settings) return;
  console.log(`\nProject: ${cwd}\n${quotaPreview(settings.config)}`);
  console.log(session ? 'Resume Claude session: ' + session : 'New Claude session');
  console.log('Claude uses your account and can read portable saves here.');
  console.log('Soft Landing replaces the status line for this session. No automatic pause without recent quota data.');
  console.log(hookLimitNotice);
  if (!await confirm('Open Claude Code? (y/N): ')) return;
  await launchClaude(checkedFolder(folder), settings.config, { resume: session || undefined, menu: true });
}

const options = [
  '1  Check setup (Codex)', '2  Show live quota (defaults)', '',
  '3  Start a separate Codex task', '4  Review saves or resume Codex tasks', '',
  '5  Sign in with ChatGPT', '6  View a paused example (offline)',
  '7  Set up MCP (Claude Code, OpenCode)',
  ...(process.platform !== 'win32' ? ['8  Run Claude Code (quota preview)'] : []),
  '', '0  Exit',
];
const menu = options.map(line => line && '  ' + highlight(line[0], ['bold', 'cyan']) + line.slice(1));
console.log(`\n  ${highlight('SOFT LANDING')}   ${version}`);
showChatHelp({ firstPrompt: true });
console.log('  Try 6 offline. No sign-in needed.');
while (true) {
  // Keep the last result or session ID visible when menu lines wrap or space is short.
  const compact = stdout.isTTY && (stdout.rows < 24 || options.some(line => line.length + 2 > stdout.columns));
  console.log(compact ? menu.filter(Boolean).join('\n') : '\n' + menu.join('\n') + '\n');
  const choice = await ask('  Choose: ');
  if (choice === null || choice === '0') { process.exitCode = 0; break; }
  process.exitCode = 0;
  try {
    if (choice === '1') await runCodex(['doctor']);
    else if (choice === '2') await runCodex(['limits']);
    else if (choice === '3') {
      const folder = await project();
      // Check local prerequisites before collecting a long goal. The app-server
      // checks again after confirmation, including the actual signed-in account.
      if (!isAbsolute(findCodex())) {
        throw new Error('Codex was not found. Install the Codex CLI or set CODEX_BIN to its full path.');
      }
      codexEnv();
      console.log('Type or paste one or more lines. Finish with . on its own line, or /cancel to go back.');
      const prompt = await ask('What should Codex do in this project? ', { multiline: true });
      if (prompt === null) continue;
      if (!prompt) throw new Error('Please enter a task.');
      const settings = await taskSettings();
      if (!settings) continue;
      const { file, config } = settings;
      console.log(`\nProject: ${checkedFolder(folder)}`);
      if (file) console.log(`Configuration: ${file}`);
      console.log(quotaPreview(config));
      console.log(`Task:\n  ${prompt.replaceAll('\n', '\n  ')}\n`);
      console.log(accessNotice(config) + '\nKeep this window open. Ctrl+C requests an orderly pause.');
      if (!await confirm('Start this task? (y/N): ')) continue;
      await runCodex(['start', '--cwd', checkedFolder(folder), `--prompt=${prompt}`], { reviewedConfig: config });
    } else if (choice === '4') {
      await savedTasks(await project());
    } else if (choice === '5') {
      const code = await new Promise((resolve, reject) => {
        const env = codexEnv();
        const child = spawnAgent(findCodex(), ['login'], { stdio: 'inherit', windowsHide: true, env });
        child.on('error', reject); child.on('exit', resolve);
      });
      if (code !== 0) throw new Error('Sign-in did not complete. Please try again.');
      await runCodex(['doctor']);
    } else if (choice === '6') await showExample();
    else if (choice === '7') await showMcpConfig();
    else if (choice === '8' && process.platform !== 'win32') await openClaude();
    else console.log('Please choose a number from the menu.');
  } catch (error) { console.error(plain(`\nNotice: ${error.message}`)); }
}
