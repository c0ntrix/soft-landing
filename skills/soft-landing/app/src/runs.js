import { checkpointSaveWarning, needsVerification, possiblePartialEffects } from './recovery.js';
import { existsSync, readdirSync } from 'node:fs';
import { RunStore, runsRoot, compareCheckpointFiles, portablePrefix } from './store.js';
import { formatFiveHourPolicy, percentage } from './limits.js';

// Portable saves always use ISO UTC. Date.parse accepts comments and
// normalizes impossible dates, which can silently reorder the picker.
export function portableTime(value) {
  if (typeof value !== 'string' || value.length > 35) return;
  const time = Date.parse(value);
  if (Number.isFinite(time) && new Date(time).toISOString() === value) return value;
}

function lastActivity(run) {
  if (run.kind === 'portable') return portableTime(run.checkpoint?.at);
  // Older saves have a creation date and may have a more recent checkpoint.
  const dates = [run.updatedAt, run.checkpoint?.at, run.createdAt];
  return dates.find(value => typeof value === 'string' && Number.isFinite(Date.parse(value)));
}

export function taskHeading(run, at) {
  const { id, status, goal, error } = run;
  return { id, status, goal, error, at };
}

// Keep just the requested fields while sorting. Retaining every tool and
// fingerprint can cost more memory than the whole terminal session.
export function listRuns(cwd, { include = () => true, select = run => run } = {}) {
  const root = runsRoot(cwd);
  if (!existsSync(root)) return [];
  const rows = [];
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    if (!include(entry.name)) continue;
    // Keep a damaged portable ID visible. RunStore rejects links and files
    // without following them, so --latest cannot silently select older work.
    if ((!entry.isDirectory() || entry.isSymbolicLink()) && !entry.name.startsWith(portablePrefix)) continue;
    let run;
    try { run = new RunStore(cwd, entry.name).load(); }
    catch (error) { run = { id: entry.name, status: 'unreadable', error: error.message }; }
    const at = lastActivity(run);
    rows.push({ id: run.id, time: Date.parse(at) || 0, value: select(run, at) });
  }
  rows.sort((a, b) => b.time - a.time || a.id.localeCompare(b.id));
  return rows.map(row => row.value);
}

const missing = 'Not recorded';

export function checkpointWarning(state) {
  const warnings = [];
  if (state.historyIncomplete) warnings.push('The interrupted turn has not been fully checked against Codex history. Verify its actions before continuing.');
  if (state.checkpointSaveFailed) warnings.push(checkpointSaveWarning);
  if (state.invalidCheckpoint) warnings.push('The latest checkpoint was invalid. Verify progress since the last valid save.');
  if (state.lastTurnCheckpointSaved === false) {
    const fallback = state.checkpoint && state.checkpoint.source !== 'controller-initial'
      ? 'Showing the previous checkpoint.'
      : 'No valid agent checkpoint has been saved yet.';
    warnings.push(`No new valid checkpoint was saved for the last turn. ${fallback}`);
  }
  if (state.toolActivitySinceCheckpoint) {
    warnings.push('Tools ran after this checkpoint. Check their outcomes before continuing.');
  }
  return warnings.join(' ') || undefined;
}

export function formatRunFiles(cwd, state) {
  const files = compareCheckpointFiles(cwd, state.checkpoint);
  const checkpoint = state.checkpointFile ? ` (${JSON.stringify(state.checkpointFile)})` : '';
  const preview = files?.length ? files.join('\n') : files ? 'No files listed.' : 'File list not recorded.';
  const heading = state.kind === 'portable' ? 'Files compared with this save' : 'Checkpoint files';
  return `${heading}${checkpoint}\n${preview}`;
}

function summaryList(label, items, empty = 'None recorded') {
  if (!Array.isArray(items)) return `${label}: ${missing}`;
  if (!items.length) return `${label}: ${empty}`;
  return [`${label}:`, ...items.map(item => `  - ${item}`)].join('\n');
}

function savedQuotaSummary(limits) {
  const label = 'Saved quota evaluation (offline)';
  if (!limits) return [`${label}: ${missing}`];
  const lines = [`${label}: ${limits.at || missing} | data at evaluation: ${limits.health || missing}`];
  lines.push(formatFiveHourPolicy(limits.fiveHourPolicy) || '5h thresholds: Not recorded');
  if (!Array.isArray(limits.windows)) lines.push('5h remaining: Not recorded');
  else {
    const readings = limits.windows
      .filter(w => w?.windowDurationMins === 300 && typeof w.key === 'string' && Number.isFinite(w.remaining))
      .map(w => `${w.key}: ${percentage(w.remaining)}`);
    lines.push(`5h remaining: ${readings.join(', ') || 'No usable reading in saved evaluation'}`);
  }
  return lines;
}

export function windowLabel(w) {
  if (w.windowDurationMins === 300) return '5-hour window';
  if (w.windowDurationMins === 10080) return 'Weekly window';
  if (typeof w.key === 'string' && w.key.endsWith('/individual')) return 'Individual allowance';
  return Number.isFinite(w.windowDurationMins) ? `${w.windowDurationMins}-minute window` : 'Quota window';
}

function quotaBlockSummary({ limits, monitor, config, pendingWarnings = [] }) {
  // Use the saved decision, even if today's thresholds or reset times differ.
  const reasons = [];
  if (monitor?.ordinaryUsageBlocked === true) reasons.push('Codex blocked ordinary usage. Recovery was unconfirmed.');
  else if (limits?.health === 'fresh' && limits.canStart === true) {
    return ['A later saved quota check passed. Resume checks again before starting.'];
  } else if (limits?.health === 'blocked') reasons.push('The account had reached a limit.');
  for (const w of Array.isArray(limits?.windows) ? limits.windows : []) {
    if (!Number.isFinite(w?.remaining) || w.remaining < 0 || w.remaining > 100) continue;
    // Beta 1 queued the first handoff only. Subsequent holds in the same
    // period still used its saved threshold, even in early pause mode.
    const legacy = !Object.hasOwn(w, 'severity') && limits.canStart === false &&
      ((limits.health === 'fresh' && Number.isFinite(config?.handoffRemaining) && w.remaining <= config.handoffRemaining) ||
       pendingWarnings?.some(p => p.severity === 'handoff' && p.key === w.key &&
         p.remaining === w.remaining && p.resetsAt === (w.resetsAt ?? null)));
    if (w.severity !== 'handoff' && !legacy) continue;
    const reason = w.remaining === 0 ? 'exhausted' : 'handoff threshold reached';
    reasons.push(`${windowLabel(w)}: ${percentage(w.remaining)} remaining (${reason}).`);
  }
  if (limits?.health === 'unknown' || !reasons.length) {
    // Saved issues include pool IDs. Display only known window names and reasons.
    const issues = Array.isArray(limits?.issues) ? limits.issues : [];
    const details = issues.flatMap(issue => {
      const match = typeof issue === 'string' && issue.match(/\/(primary|secondary|individual): (stale|invalid(?: \(missing window\))?|reset needs fresh confirmation)$/);
      return match ? [`${match[1]} window: ${match[2]}`] : [];
    });
    reasons.push(`Quota unknown: ${details.join(', ') || 'saved data unavailable'}.`);
  }
  return [
    `Saved quota check (offline): ${limits?.at || missing}`,
    ...reasons.map(reason => `Blocked at that check: ${reason}`),
    'Recheck with q in the saved task menu or limits --run ID, then resume manually when safe.',
  ];
}

export function mayBeActive(state) {
  return Boolean(state.turnId || state.startPending || ['creating-thread', 'starting', 'running'].includes(state.status));
}

export function reviewDetails(state) {
  const pending = state.tools && Object.entries(state.tools).filter(([, tool]) => needsVerification(tool));
  const actions = pending?.slice(0, 8).map(([id, tool]) => {
    const text = String(tool.command || tool.target || '');
    const shortened = text.length > 240;
    const exit = Number.isInteger(tool.exitCode) ? ' (exit ' + tool.exitCode + ')' : '';
    const warning = possiblePartialEffects(tool) ? 'Failed' + exit + ', possible partial effects. Verify before repeating: ' : '';
    return { id, type: tool.type, partial: !!warning, text: warning + (shortened ? text.slice(0, 240) + '…' : text), shortened };
  });
  const unknownDeliveries = (state.warnings || [])
    .filter(warning => warning.status === 'delivery-outcome-unknown')
    .map(warning => `Turn ${warning.turnId || 'unknown'}${warning.at ? ` at ${warning.at}` : ''}`);
  let checkpointStatus = checkpointWarning(state);
  const beforeFirstTurn = state.checkpoint?.source === 'controller-initial' &&
    !state.turnId && !state.lastTurnId && !state.startPending &&
    ['created', 'ready', 'waiting-for-budget'].includes(state.status);
  if (!checkpointStatus && state.kind !== 'portable' && state.lastTurnCheckpointSaved !== true && !beforeFirstTurn) {
    checkpointStatus = `Last turn checkpoint status: ${missing}`;
  }
  const notes = [];
  if (actions && (pending.length > actions.length || actions.some(a => a.shortened))) {
    notes.push(`Preview of ${actions.length} of ${pending.length} unconfirmed actions. Check full details in .soft-landing/runs/${state.id}/state.json.`);
  }
  if (mayBeActive(state)) {
    notes.push('This run was in progress at its last save. Check the Codex thread and verify the controller and app-server have stopped before unlocking or resuming.');
  }
  if (state.status === 'waiting-for-budget') notes.push(...quotaBlockSummary(state));
  const policy = state.config?.weekdayThresholds ? savedQuotaSummary(state.limits) : [];
  return { actions, unknownDeliveries, checkpointStatus, notes, policy };
}

export function formatRunSummary(state) {
  const { checkpoint } = state;
  const { actions, unknownDeliveries, checkpointStatus, notes, policy } = reviewDetails(state);
  const unknownActions = actions?.map(({ id, type, partial, text }) =>
    `${id} (${type || 'tool'}${partial ? '' : ', outcome-unknown'})${text ? `: ${text}` : ''}`);
  const initial = checkpoint?.source === 'controller-initial' ? ' (controller initial)' : '';
  const portable = state.kind === 'portable';
  const saved = portable ? 'Saved' : 'Checkpoint';
  const when = portable ? portableTime(checkpoint?.at) : state.checkpointFile || checkpoint?.at;
  const suffix = portable ? '' : ' in checkpoint';
  const lines = [
    `${portable ? 'Save ID' : 'Run'}: ${state.id || missing}`,
    `Status: ${state.status || missing}`,
    portable && 'Portable save. No Codex thread or quota is attached.',
    ...notes,
    `Goal: ${state.goal || checkpoint?.goal || missing}`,
    state.goal && checkpoint?.goal && checkpoint.goal !== state.goal && `${saved} goal: ${checkpoint.goal}`,
    state.priorGuidance && `Earlier guidance: ${state.priorGuidance}`,
    state.unconfirmedResumePrompt && `Unconfirmed guidance: ${state.unconfirmedResumePrompt}`,
    state.pendingResumePrompt && `Pending guidance: ${state.pendingResumePrompt}`,
    `${saved}: ${when || missing}${initial}`,
    checkpointStatus,
    summaryList('Completed' + suffix, checkpoint?.completed),
    summaryList(portable ? 'Tests' : 'Tests recorded in checkpoint', checkpoint?.tests, missing),
    summaryList('Open' + suffix, checkpoint?.open),
    summaryList('Uncertain' + suffix, checkpoint?.uncertain),
    `${saved} next step: ${checkpoint?.nextStep || missing}`,
    summaryList('Unknown actions', unknownActions),
  ];
  if (unknownDeliveries.length) lines.push(summaryList('Unknown warning deliveries', unknownDeliveries));
  if (state.error) lines.push(`Error: ${state.error}`);
  if (state.needsAttention) lines.push(`Needs attention: ${state.needsAttention}`);
  // The recorded plan can predate an action whose receipt was lost.
  lines.push(...policy, 'Safe next step: Verify the workspace and check any uncertain outcomes before continuing.');
  return lines.filter(Boolean).join('\n');
}
