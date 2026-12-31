#!/usr/bin/env node
import { needsVerification } from './recovery.js';
import { isDeepStrictEqual, parseArgs } from 'node:util';
import { realpathSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { loadConfig, savedConfig, pluginSettings, thresholdConfig, validateConfig } from './config.js';
import { Controller, SignInRequired } from './controller.js';
import { launchClaude } from './claude.js';
import { serveMcp } from './mcp.js';
import { canReviewPortable, checkpointTools, relatedSaveNotice, sharePreview } from './portable.js';
import { InvalidCodexBin, version } from './environment.js';
import { jsonFieldError, bindProject, projectFolder, readInputFile } from './inputs.js';
import { codexEnv, sameWorkspace } from './profile.js';
import { AppServer } from './rpc.js';
import { effectiveThresholds, LimitMonitor, formatFiveHourPolicy, percentage, validateSavedMonitor } from './limits.js';
import { RunStore, UnverifiedCopyError, manualCopyHint, acquireLock, inspectCheckpointFiles, unlock, validRunId } from './store.js';
import { doctor, readQuotaOnce } from './doctor.js';
import { assess, checkProfile, windowLabels } from './plugin-quota.js';
import { checkpointWarning, formatRunFiles, formatRunSummary, listRuns, taskHeading } from './runs.js';
import { thresholds, agentText, escapeJsonControls, liveQuota, plain, quotaNotice, reviewCopy, statusLabel, statusRow, taskResult } from './terminal.js';

const help = `Soft Landing ${version}
With the skill, add this to your prompt
  Use Soft Landing. Save my place at each milestone.
  For automatic quota checks, see github.com/c0ntrix/soft-landing#install

Usage:
  Installed from a ZIP? Replace --help with a command below.
  From source, run node src/cli.js followed by a command.
  Select a project with --cwd DIRECTORY. Defaults to the current folder.
  Keep that folder for later saves and reviews. Subfolders have their own saves.

Save and review progress offline
  demo    Try a simulated pause in a temporary folder. No account needed.
  save [--cwd DIRECTORY] [--json]
  review [--run ID | --latest] [--cwd DIRECTORY]
  review --list [--offset N] [--cwd DIRECTORY]
  status --pick    Choose a task by number and review it offline.
  status --list
  status [--run ID] [--json]
  status --run ID --summary
  status --run ID --files

  Pass one UTF-8 JSON object to save on stdin. Include goal and nextStep.
  Optional lists are completed, open, tests, uncertain and files.
  Soft Landing saves notes and file fingerprints without copying your files.
  Omit secrets. Project MCP clients can read portable saves.

  Use status --list for IDs or review --list for portable goal previews.
  For the next 10 saves, pass nextOffset as --offset.
  Use status --run ID --summary to read the notes, or replace --summary
  with --files to compare the listed files. For portable saves, get both
  as JSON with review --run ID.

Codex quota and separate supervised tasks
  doctor [--json]
  limits [--plugin | --thresholds WARN/PAUSE | --config FILE | --run ID]
  start --prompt "TASK" [--thresholds WARN/PAUSE | --config FILE]
  start --prompt-file FILE [--thresholds WARN/PAUSE | --config FILE]
  resume --run ID [--prompt "GUIDANCE" | --prompt-file FILE] [--config FILE]
  unlock

  Sign in to Codex with ChatGPT. Use limits --plugin to preview your policy.
  Codex warning/pause defaults (remaining): 5h 15/5%, 7d 10/3%, other 20/5%. Try --thresholds 30/15.
  Press Ctrl+C once to request a save and pause, twice to interrupt.
  Resume is manual and only works for supervised Codex tasks.

Other integrations
  status --run ID --share-preview
  mcp --cwd DIRECTORY [--share REFERENCE]
  claude [--thresholds WARN/PAUSE] [--resume UUID]

  MCP requires --cwd. Use --share-preview before sharing supervised work.
  The experimental claude command launches an interactive POSIX session.
  Same window defaults as Codex. No automatic pause without recent status-line data.
  Use --version to check your installation.`;

const string = { type: 'string' };
const flag = { type: 'boolean' };
const options = {
  cwd: string, config: string, thresholds: string, run: string, resume: string, prompt: string, 'prompt-file': string,
  pick: flag, list: flag, offset: string, summary: flag, files: flag, 'share-preview': flag, share: string, json: flag, latest: flag, plugin: flag,
  help: { type: 'boolean', short: 'h' }, version: { type: 'boolean', short: 'v' },
};
const taskOptions = ['config', 'prompt', 'prompt-file'];
const commands = {
  doctor: ['json'], status: ['run', 'pick', 'list', 'summary', 'files', 'share-preview', 'json'], limits: ['plugin', 'config', 'thresholds', 'run'],
  start: [...taskOptions, 'thresholds'], resume: [...taskOptions, 'run'], unlock: [], mcp: ['share'],
  claude: ['thresholds', 'resume'], demo: [], save: ['json'], review: ['run', 'latest', 'list', 'offset'],
};

function parseCommand(args) {
  const { values, positionals, tokens } = parseArgs({ args, allowPositionals: true, options, tokens: true });
  const [command] = positionals;
  if (values.version || values.help || !args.length) return { info: values.version ? version : help };
  if (positionals.length !== 1 || !Object.hasOwn(commands, command)) throw new Error(help);
  if (command === 'status' && values.pick && Object.keys(values).some(key => key !== 'pick' && key !== 'cwd')) {
    throw new Error('Use status --pick on its own or with --cwd.');
  }
  if (command === 'status' && values.list && (values.run !== undefined || values.summary || values.files || values.json || values['share-preview'])) {
    throw new Error('Use status --list on its own.');
  }
  if (values.summary && values.files) throw new Error('Use either --summary or --files');
  if (values['share-preview'] && (!values.run || values.summary || values.files || values.json)) {
    throw new Error('Use status --run ID --share-preview on its own.');
  }
  const view = values.summary ? '--summary' : values.files ? '--files' : null;
  if (view && command !== 'status') throw new Error(`${view} is only available with status --run ID`);
  if (view && !values.run) throw new Error(`status ${view} requires --run ID`);
  if (view && values.json) throw new Error(`Use --json or ${view} separately.`);
  if (command === 'start' && values.run !== undefined) throw new Error('start creates a new task. Omit --run or use resume --run ID to continue a saved task.');
  if (values.prompt !== undefined && values['prompt-file'] !== undefined) throw new Error('Use either --prompt or --prompt-file.');
  if (command === 'resume' && !values.run) throw new Error('resume requires --run ID');
  if (command === 'mcp' && !values.cwd) throw new Error('mcp requires --cwd DIRECTORY. Choose the project to share.');
  if (command === 'limits' && values.run !== undefined && values.config !== undefined) throw new Error('Use either limits --run or limits --config.');
  const seen = new Set();
  for (const { kind, name, value } of tokens) {
    if (kind !== 'option') continue;
    if (seen.has(name)) throw new Error(`Specify --${name} only once.`);
    if (name !== 'cwd' && !commands[command].includes(name)) throw new Error(`${command} does not accept --${name}.`);
    if (typeof value === 'string' && !value.trim()) throw new Error(`--${name} requires a nonempty value.`);
    seen.add(name);
  }
  if (seen.has('thresholds') && seen.has('config')) throw new Error('Use either --thresholds or --config.');
  if (seen.has('thresholds') && seen.has('run')) throw new Error('Use either limits --run or limits --thresholds.');
  if (seen.has('latest') && seen.has('run')) throw new Error('Use either review --run ID or review --latest.');
  if (command === 'review' && values.list && (values.run || values.latest)) {
    throw new Error('Use review --list without --run or --latest.');
  }
  if (seen.has('offset')) {
    if (!values.list) throw new Error('Use --offset only with review --list.');
    const offset = Number(values.offset);
    if (!/^\d+$/.test(values.offset) || !Number.isSafeInteger(offset)) throw new Error('Use a nonnegative integer for --offset.');
    values.offset = offset;
  }
  if (values.plugin && (values.config || values.thresholds || values.run)) throw new Error('Use limits --plugin on its own.');
  return { command, values };
}

export function displayLimits(result, { plugin = false, config } = {}) {
  console.log(`Limit data: ${result.health}`);
  const label = plugin && windowLabels(result.windows);
  for (const w of result.windows) {
    const reset = Number.isFinite(w.resetsAt) ? new Date(w.resetsAt * 1000).toLocaleString() : 'unknown';
    const minutes = Number.isFinite(w.windowDurationMins) ? w.windowDurationMins : '?';
    const name = plugin ? label(w) || 'Window' : plain(w.key).replace(/\s+/g, ' ');
    const pair = config?.windowThresholds ? ' | ' + thresholds(config, effectiveThresholds(w, config, result.fiveHourPolicy)) : '';
    console.log(`${name}: ${percentage(w.remaining, w.usedPercent)} remaining | ${minutes} min | reset ${reset}${pair}`);
  }
  if (plugin) {
    if (result.issues.length) console.log('Quota readings are incomplete.');
  } else for (const issue of result.issues) console.log(plain(issue).replace(/\s+/g, ' '));
  if (!plugin && result.health === 'fresh' && !result.canStart) console.log('Pause threshold reached. New turns are on hold.');
  const policy = formatFiveHourPolicy(result.fiveHourPolicy);
  if (policy) {
    const reading = result.windows.some(w => w.profiled);
    console.log(reading ? policy : `${policy} | no usable 5h reading`);
  }
}

// Preserve the original notes for JSON readers without replaying terminal controls.
function printJson(json) {
  console.log(escapeJsonControls(json));
}

export function printSharePreview(cwd, id) {
  const { review, args } = sharePreview(cwd, id);
  console.log('Offline preview. The client can send these notes and live file checks to its model provider.');
  printJson(JSON.stringify(review, null, 2));
  return args;
}

async function readNotes() {
  const usage = 'Pass one UTF-8 JSON object with goal and nextStep on stdin. Omit secrets.';
  if (process.stdin.isTTY) throw new Error(usage);
  // Allow whitespace and JSON escapes around the 32 KiB of portable notes.
  const bytes = Buffer.alloc(1024 * 1024);
  let length = 0;
  try {
    for await (const chunk of process.stdin) {
      const offset = length;
      length += chunk.length;
      if (length > bytes.length) break;
      bytes.set(chunk, offset);
    }
  } catch { throw new Error('Cannot read stdin. ' + usage); }
  if (length > bytes.length) throw new Error('Keep the JSON on stdin within 1 MiB.');
  // Parser diagnostics can quote the original input.
  let text, notes;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, length));
    notes = JSON.parse(text);
  }
  catch { throw new Error(usage); }
  if (notes && typeof notes === 'object' && !Array.isArray(notes) && jsonFieldError(text, notes, { flat: true })) {
    throw new Error('Use a flat JSON object and include each field only once.');
  }
  return notes;
}

async function saveCheckpoint(values) {
  // Bind the selected project before waiting for input, just as a connected client would.
  const { call } = checkpointTools(values.cwd || process.cwd());
  const { id, at, fingerprintedCount, absent, unchecked, notesUnavailable } = JSON.parse(call('save_checkpoint', await readNotes()));
  if (values.json) {
    return console.log(JSON.stringify({ id, at, fingerprintedCount, absentCount: absent.length, uncheckedCount: unchecked.length, notesUnavailable }));
  }
  console.log(`Saved progress · ${id}`);
  if (notesUnavailable) console.log('The text copy could not be saved. Check free disk space.');
  if (fingerprintedCount) console.log(`File fingerprints saved · ${fingerprintedCount}`);
  if (absent.length) console.log(`Confirmed absent · ${absent.length}`);
  if (!fingerprintedCount && !absent.length && !unchecked.length) console.log('Notes only. No files listed.');
  console.log(`Review it in this project with status --run ${id} --summary.`);
  console.log('From another folder, add --cwd with the original project path.');
  if (unchecked.length) console.log(`Inspect unchecked files (${unchecked.length}) with status --run ${id} --files.`);
}

function reviewCheckpoint({ cwd, run, latest, list, offset = 0 }) {
  // Keep local recovery advice out of MCP and JSON listings.
  let hint = '';
  const { call } = checkpointTools(cwd || process.cwd(), undefined, error => {
    if (error instanceof UnverifiedCopyError) hint = ' ' + manualCopyHint + ' Compare with the original chat and current files before acting.';
  });
  if (list) return printJson(call('list_checkpoints', { offset }));
  const choose = 'Use status --list for IDs or review --list for portable goal previews, then review --run ID.';
  if (!run) {
    const { checkpoints: [first, second], warning } = JSON.parse(call('list_checkpoints', {}));
    // A damaged record can be newer than every checkpoint we can still read.
    if (warning) throw new Error(warning + hint + ' For a known good save, use review --run ID.');
    if (!first) throw new Error('No portable saves in this project. Open the original project folder or use --cwd DIRECTORY. Check status --list for supervised Codex tasks.');
    if (second && Date.parse(first.at) === Date.parse(second.at)) {
      throw new Error('Several saves share the newest timestamp. ' + choose);
    }
    if (second && !latest) {
      throw new Error('This project has several portable saves. ' + choose + ' For the newest, use review --latest.');
    }
    run = first.id;
  }
  let review;
  try { review = call('review_checkpoint', { id: run }); }
  catch {
    if (hint) throw new Error('Cannot review that save.' + hint);
    throw new Error('Cannot review that save in this project. Check the ID and open the original project folder or use --cwd DIRECTORY. ' +
      'Subfolders have separate saves. ' +
      'To inspect local notes offline, use status --pick. For supervised Codex tasks, use status --run ID --summary.');
  }
  printJson(review);
}

// Keep local recovery available, but don't present another project's notes
// and this folder's file checks as a current handoff.
function statusWarning(cwd, run, selected = false) {
  return statusNotice(cwd, run, selected)?.full;
}

function statusNotice(cwd, run, selected = false) {
  if (run.cwd && run.cwd !== cwd && !sameWorkspace(run.cwd, cwd)) {
    return { full: 'Offline review only. File checks use this folder. Open the original project folder to continue or share this task.' };
  }
  if (run.kind === 'portable' && !canReviewPortable(cwd, run)) {
    return { full: 'Offline review only. The saved notes are unavailable for handoff.' };
  }
  if (selected) return relatedSaveNotice(cwd, run);
}

// Corrupt saves can include invalid IDs, free-form statuses or annotated dates.
function listEntry(cwd, run, at) {
  const name = validRunId(run.id) ? run.id : '[invalid run ID]';
  const label = statusWarning(cwd, run) ? 'Unavailable for handoff' : statusLabel(run.status);
  return `${name}  ${at ? new Date(at).toISOString() : 'No date'}  ${label}`;
}

async function pickStatus(path) {
  const { pickTask, showPickedTask } = await import('./task-picker.js');
  const folder = bindProject(path);
  const state = await pickTask(folder, { exit: 'exit', onEmpty() {
    console.log('Open the folder where you saved or use --cwd DIRECTORY.');
  } });
  if (!state) return;
  const warning = statusNotice(folder.cwd, state, true);
  if (warning) console.log(warning.full);
  const review = await showPickedTask(folder, state, inspectCheckpointFiles(folder.cwd, state.checkpoint));
  if (!review) return;
  const latest = review.refreshed ? statusNotice(folder.cwd, state, true) : warning;
  if (latest && latest.full !== warning?.full) console.log(latest.full);
  const label = '\nSave ID: ' + plain(state.id);
  console.log(label);
  if (canReviewPortable(folder.cwd, state)) console.log(reviewCopy(state, review, latest, label));
}

function showStatus(cwd, values) {
  if (values['share-preview']) {
    const args = printSharePreview(cwd, values.run);
    console.log('To share this save, append these two strings to the MCP server arguments and restart the client.');
    return printJson(JSON.stringify(args));
  }
  const state = values.run && new RunStore(cwd, values.run).load();
  if (values.files || values.summary) {
    const warning = statusWarning(cwd, state, true);
    if (warning) console.log(warning);
    const text = values.files ? escapeJsonControls(formatRunFiles(cwd, state)) : formatRunSummary(state);
    return console.log(plain(text));
  }
  if (values.list || (!state && !values.json && process.stdout.isTTY)) {
    const runs = listRuns(cwd, { select: values.list ? (run, at) => listEntry(cwd, run, at) : taskHeading });
    if (!runs.length) return console.log('No Soft Landing tasks in this project yet.');
    if (values.list) return console.log(runs.join('\n'));
    for (const run of runs) console.log(statusRow(run, process.stdout.columns || 100));
    return console.log('Review a task with status --run ID --summary.');
  }
  // Keep the original redirected status format for scripts. The JSON list
  // skips tool history. Ask for one ID to get the full observations.
  const select = run => ({
    id: run.id, status: run.status, threadId: run.threadId, goal: run.goal,
    checkpointGoal: run.checkpoint?.goal !== run.goal ? run.checkpoint?.goal : undefined,
    updatedAt: run.kind === 'portable' ? run.checkpoint?.at : run.updatedAt, kind: run.kind,
    pendingResumePrompt: run.pendingResumePrompt, unconfirmedResumePrompt: run.unconfirmedResumePrompt,
    checkpoint: run.checkpointFile, nextStep: run.checkpoint?.nextStep,
    checkpointWarning: [statusWarning(cwd, run, Boolean(state)), checkpointWarning(run)].filter(Boolean).join(' ') || undefined,
    error: run.error, needsAttention: run.needsAttention,
    ...(values.json && !state ? {
      unknownActions: run.tools && Object.values(run.tools).filter(needsVerification).length,
      unknownDeliveries: run.warnings?.filter(w => w.status === 'delivery-outcome-unknown').length,
    } : { tools: run.tools, warnings: run.warnings, priorGuidance: run.priorGuidance }),
  });
  const records = state ? [select(state)] : listRuns(cwd, { select });
  if (values.json) return printJson(JSON.stringify(state ? records[0] : records));
  if (!records.length) console.log('No Soft Landing tasks in this project yet.');
  for (const record of records) printJson(JSON.stringify(record, null, 2));
}

function savedSettings(cwd, state, configFile) {
  if (state.kind === 'portable') throw new Error('This portable save has no Codex thread or quota. Review it offline with status --run ID --summary.');
  if (!sameWorkspace(state.cwd, cwd)) throw new Error('Saved task does not match this workspace.');
  const saved = state.config;
  if (!configFile && (!saved || typeof saved !== 'object' || Array.isArray(saved) || !Object.keys(saved).length)) {
    throw new Error('No usable quota settings saved for this task. Inspect the run and supply a configuration file to resume.');
  }
  validateSavedMonitor(state.monitor);
  return configFile ? loadConfig(configFile) : savedConfig(saved);
}

const offlineReview = 'Offline review: run status --pick with this CLI in your project folder.';

async function checkPluginLimits({ config, onMentionOnly }) {
  if (config.windowThresholds) console.log('Codex plugin thresholds by window');
  else console.log(`Codex plugin thresholds | warn at ${config.warningRemaining}% | pause at ${config.handoffRemaining}%`);
  console.log('Configured mode: ' + (onMentionOnly ? 'Selected chats' : 'All chats'));
  if (process.env.SOFT_LANDING_CODEX === 'off') {
    console.log('SOFT_LANDING_CODEX=off in this environment disables automatic checks here.');
  }
  console.log('Chat hooks not verified. Review both commands in /hooks or Settings → Hooks.');
  if (onMentionOnly) console.log('Start a prompt with "Use Soft Landing." to request checks in that chat.');
  let result;
  try { result = await checkProfile(config); }
  catch (error) {
    const advice = error instanceof InvalidCodexBin ? error.message : 'Check your connection and sign-in.';
    throw new Error('Could not check the default Codex profile. ' + advice + '\n' + offlineReview);
  }
  displayLimits(result, { plugin: true, config });
  // This is a policy preview. Hook trust and chat activation belong to Codex.
  const { level } = assess(result);
  const decisions = {
    pause: 'Hold the prompt until quota recovers.',
    warning: 'Allow the prompt and ask Codex to save progress.',
    ok: 'Allow the prompt.',
    unknown: 'No automatic pause. Check quota manually.',
  };
  console.log('If checks are active | ' + decisions[level]);
  if (level === 'pause') process.exitCode = 2;
  if (level === 'unknown') {
    console.log(offlineReview);
    process.exitCode = 1;
  }
  return result;
}

async function checkLimits(config, state, menu) {
  // Keep the run's known windows and account denial without loading its warning history.
  const { expected, ordinaryUsageBlocked } = state?.monitor ?? {};
  const monitor = new LimitMonitor(config, { expected, ordinaryUsageBlocked });
  const rpc = new AppServer();
  try {
    const result = await readQuotaOnce(rpc, monitor, { state, menu });
    if (state) console.log('Live quota using saved task settings (default provider, thread not loaded)');
    if (menu) console.log(liveQuota(result, config));
    else displayLimits(result, { config });
    if (monitor.ordinaryUsageBlocked) console.log('Ordinary usage is blocked until Codex confirms recovery.');
    if (state) console.log(result.canStart ? 'Default provider check passed. Resume checks again.' : 'Quota blocks resume.');
    else if (menu) console.log(result.canStart ? 'Enough quota to start with the defaults.' : 'New tasks are on hold. Check again later.');
    if (!result.canStart) process.exitCode = 2;
    return result;
  } finally { await rpc.close(); }
}

function readPrompt(values, resume) {
  const file = values['prompt-file'];
  const prompt = file ? readInputFile(file, 'Task file').trim() : (values.prompt || '').trim();
  if (file && !prompt) throw new Error('The task file is empty.');
  if (!resume && !prompt) throw new Error('start requires --prompt or --prompt-file');
  return prompt;
}

export class PreviewChanged extends Error {
  constructor(files) {
    super('Files changed since the preview. Review the updated list before resuming.');
    this.files = files;
  }
}

async function runTask({ cwd, config, store, saved, prompt, menu, reviewedFiles }) {
  const resume = Boolean(saved);
  let lock;
  let controller;
  let observed;
  let signals = 0;
  const onSignal = () => {
    if (!controller || controller.finished) return;
    const stopping = ++signals === 1 ? controller.pause() : controller.interrupt();
    stopping.catch(error => controller.fail(error));
  };
  process.on('SIGINT', onSignal);
  try {
    lock = acquireLock(cwd);
    store.guard(lock);
    // The preview and configuration may predate another controller's last write.
    if (resume && !isDeepStrictEqual(store.load(), saved)) {
      throw new Error('This task changed. Review the saved task again before resuming.');
    }
    if (resume && reviewedFiles?.length) {
      const current = inspectCheckpointFiles(cwd, saved.checkpoint);
      if (!isDeepStrictEqual(current, reviewedFiles)) throw new PreviewChanged(current);
    }
    controller = new Controller({ cwd, config, store });
    lock.update(controller.rpc.child.pid);
    controller.on('limits', limits => { observed = limits; });
    controller.on('message', text => {
      const message = agentText(text);
      if (message) console.log(message);
    });
    controller.on('notice', (text, record) => {
      const message = record ? quotaNotice(record, observed) : plain(text);
      console.error(`[Soft Landing] ${message}`);
    });
    controller.on('checkpoint', name => console.log(menu ? '  Progress saved' : `[Progress saved] ${name}`));
    if (menu) {
      controller.once('running', () => console.log('Codex is running. Press Ctrl+C once to request a pause.'));
      console.log('\nChecking quota before starting…');
    } else console.log(plain(`Run: ${store.id}\nState: ${store.dir}`));
    await controller.prepare(resume ? { resume, resumePrompt: prompt } : { goal: prompt });
    const state = await controller.run();
    console.log(taskResult(state, menu));
    if (!['turn-completed', 'paused'].includes(state.status)) process.exitCode = 2;
    return state;
  } catch (error) {
    if (error instanceof SignInRequired) {
      // An explicit sign-in refusal leaves the reviewed task unchanged.
      if (resume && prompt) {
        const message = menu
          ? 'ChatGPT sign-in required. This attempt did not save or send your note. Copy it before leaving.'
          : `${error.message} This attempt did not save or send your instructions. ` +
            `Check status --run ${store.id} --summary in this project and include any missing instructions when you resume.`;
        throw new SignInRequired(message, { cause: error });
      }
      if (menu) {
        const status = resume ? 'Task not resumed.' : 'Task saved.';
        throw new Error(`${status} Choose 5 to sign in with ChatGPT, then 4 to return to this task.`, { cause: error });
      }
    }
    if (observed && !observed.canStart && controller.state.status === 'waiting-for-budget') {
      console.log(liveQuota(observed, config));
      console.log(menu ? 'Task saved. Choose 4, select the task and press q to check quota again.'
        : `Task saved. Recheck with limits --run ${store.id} in this project.`);
    }
    throw error;
  } finally {
    // A terminal interrupt can arrive after the result is printed while
    // the server is still exiting. Keep the lock if shutdown fails.
    try {
      await controller?.close();
      lock?.release();
    } finally { process.off('SIGINT', onSignal); }
  }
}

export async function main(args = process.argv.slice(2), { reviewed, reviewedFiles, reviewedConfig, menu = false } = {}) {
  const { command, values, info } = parseCommand(args);
  if (info) return console.log(info);
  if (command === 'demo') {
    if (values.cwd) throw new Error('Use demo on its own. It creates a temporary project.');
    const { offlineExample } = await import('./demo.js');
    const { warning, pause, preview, result } = offlineExample();
    return console.log(['Soft Landing · Offline simulation · No account data used',
      `Simulated warning · ${warning}% of 5h quota left · Agent saved progress`,
      `Simulated pause · ${pause}% of 5h quota left · No reply from the review service`, '', preview, '', result].join('\n'));
  }
  if (command === 'doctor') {
    const result = await doctor({ menu });
    const outcome = result.error || (result.canStart ? 'Ready for a separate Codex task.' : 'Connected. New Codex tasks are on hold.');
    console.log(values.json ? JSON.stringify(result) : plain([...result.checks, outcome].join('\n')));
    if (!result.ok && !values.json) console.log(menu ? 'Offline review: choose 4.' : offlineReview);
    if (menu && result.ok) console.log('This check uses the defaults. For a saved task, choose 4, then q.');
    if (!result.ok) process.exitCode = 2;
    return result;
  }
  if (command === 'mcp') return serveMcp(checkpointTools(values.cwd, values.share));
  if (command === 'save') return saveCheckpoint(values);
  if (command === 'review') return reviewCheckpoint(values);
  if (command === 'status' && values.pick) return pickStatus(values.cwd || process.cwd());
  const cwd = projectFolder(values.cwd || process.cwd());
  if (command === 'claude') return launchClaude(cwd, values.thresholds ? thresholdConfig(values.thresholds) : validateConfig(), { resume: values.resume });
  if (command === 'status') return showStatus(cwd, values);
  if (command === 'unlock') {
    unlock(cwd);
    return console.log('Stale controller lock removed. Inspect the saved task before resuming.');
  }
  const store = values.run ? new RunStore(cwd, values.run) : null;
  const saved = store && (reviewed ?? store.load());
  let config;
  if (saved) config = savedSettings(cwd, saved, values.config);
  // Use the settings shown at confirmation even if the file has since changed.
  else if (reviewedConfig) config = validateConfig(reviewedConfig);
  else if (values.plugin) return checkPluginLimits(pluginSettings(codexEnv()));
  else if (values.thresholds) config = thresholdConfig(values.thresholds);
  else config = loadConfig(values.config);
  if (command === 'limits') return checkLimits(config, saved, menu);
  const prompt = readPrompt(values, command === 'resume');
  return runTask({ cwd, config, store: store || new RunStore(cwd), saved, prompt, menu, reviewedFiles });
}

export async function runCli() {
  try { await main(); }
  catch (error) {
    console.error(plain(`Soft Landing: ${error.message}`));
    process.exitCode = 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(resolve(process.argv[1]))).href) await runCli();
