import { stdout } from 'node:process';
import { existsSync, lstatSync } from 'node:fs';
import { offlineExample } from './demo.js';
import { isAbsolute, join } from 'node:path';
import { ask, confirm, discardInputWhile, unsafeInput } from './menu-input.js';
import { claudeSessionProblem, hookLimitNotice, launchClaude } from './claude.js';
import { mcpSetup } from './mcp-config.js';
import { approvedCheckpoint, canReviewPortable, relatedSaveNotice, relatedSaveWarning } from './portable.js';
import { main, PreviewChanged, printSharePreview } from './cli.js';
import { SignInRequired } from './controller.js';
import { loadConfig, thresholdConfig, savedConfig, validateConfig } from './config.js';
import { pickTask, showPickedTask } from './task-picker.js';
import { highlight, plain, quotaPreview, reviewCopy } from './terminal.js';
import { findCodex, spawnAgent, version } from './environment.js';
import { bindProject, checkedFolder } from './inputs.js';
import { codexEnv, sameWorkspace } from './profile.js';
import { inspectCheckpointFiles } from './store.js';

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
  console.log('\n' + quotaPreview(validateConfig(), 'Defaults'));
  while (true) {
    const input = await ask('Warn/pause (e.g. 30/15)' + (allowFile ? ', JSON file path' : '') + ' or Enter for defaults: ', { trim: false });
    const answer = input?.trim();
    if (input === null || answer === '/cancel') return;
    if (!answer) return { config: validateConfig() };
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

async function showCheckpoint(folder, run, files = inspectCheckpointFiles(folder.cwd, run.checkpoint)) {
  const { cwd } = folder;
  if (run.status === 'unreadable') throw new Error(run.error);
  // Recheck before offering a handoff: another save can arrive during review.
  const review = await showPickedTask(folder, run, files, () => {
    if (run.cwd && !sameWorkspace(run.cwd, cwd)) return 'Offline only: open original folder.';
    if (run.kind !== 'portable') return;
    if (!canReviewPortable(cwd, run)) return 'Offline only: cannot share notes.';
    return relatedSaveWarning(cwd, run, { compact: true });
  });
  if (!review) return;
  if (run.kind !== 'portable' && run.config && Object.keys(run.config).length) {
    try {
      const config = savedConfig(run.config);
      console.log('\n' + quotaPreview(config, 'Saved thresholds'));
      console.log(accessNotice(config));
    } catch { console.log('Saved settings are invalid. Review the configuration before resuming.'); }
  }
  return review;
}

async function showExample() {
  const { preview, result, warning, pause } = offlineExample();
  console.log(`\nDemo 5h quota left: warn ${warning}%, pause ${pause}%`);
  console.log(preview);
  const choice = await ask('Offline demo · r receipt / Enter back: ');
  if (choice?.toLowerCase() === 'r') {
    console.log('\n' + result);
    console.log('\nIn a real chat, check the receipt');
    console.log('and tell your agent what you found.');
    console.log('For supervised Codex tasks, use 4');
    console.log('and press a before you resume.');
    await ask('\nOffline example · Enter to return: ');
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
  const run = await pickTask(folder, { onEmpty() {
    showChatHelp();
    console.log('  Install the skill separately for');
    console.log('  Claude Code, OpenCode or Gemini CLI.');
  } });
  if (!run) return;
  console.log();
  const review = await showCheckpoint(folder, run);
  if (!review) return;
  const moved = run.cwd && !sameWorkspace(run.cwd, cwd);
  if (moved || run.kind === 'portable') {
    const projectLabel = 'Project: ' + cwd;
    const returnPrompt = '\nPress Enter to return to the menu: ';
    console.log(projectLabel);
    if (moved || !canReviewPortable(cwd, run)) {
      if (run.kind === 'portable') console.log('Save ID: ' + plain(run.id));
      console.log('Offline review only.');
      console.log(moved ? 'Open the original project folder\nto continue or share this task.' : 'These notes cannot be shared.');
    } else {
      const warning = relatedSaveNotice(cwd, run);
      if (warning) console.log(highlight(warning.full, 'yellow'));
      console.log(reviewCopy(run, review, warning, projectLabel, returnPrompt));
    }
    return ask(returnPrompt);
  }
  console.log('\nVerify changes and unconfirmed actions before continuing.');
  const options = ['--cwd', cwd, '--run', run.id];
  const context = { reviewed: run, reviewedFiles: review.files };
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
        if (note && error instanceof SignInRequired) {
          console.error('\n' + error.message);
          console.error('Press Enter to return to the menu. Choose 5 to sign in, then 4 to review the task. Use a to add any missing note.');
          continue;
        }
        if (!(error instanceof PreviewChanged)) throw error;
        console.log('\n' + error.message + '\n');
        context.reviewedFiles = (await showCheckpoint(folder, run, error.files))?.files;
        if (context.reviewedFiles === undefined) return;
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
  // The controller can save again while the user chooses a client.
  if (id) {
    try { approvedCheckpoint(folder, args[1]); }
    catch { throw new Error('The shared save changed or is unavailable. Choose 4 and preview it again before connecting.'); }
  }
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
  '1  Check Codex connection', '2  Show live quota (defaults)', '',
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
