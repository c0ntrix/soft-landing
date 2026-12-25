import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { RunStore } from './store.js';
import { formatFiveHourPolicy } from './limits.js';

export function listRuns(cwd) {
  const root = join(cwd, '.soft-landing', 'runs');
  if (!existsSync(root)) return [];
  return readdirSync(root, { withFileTypes: true }).filter(e => e.isDirectory() && !e.isSymbolicLink()).map(entry => {
    try { return new RunStore(cwd, entry.name).load(); }
    catch (error) { return { id: entry.name, status: 'unreadable', error: error.message }; }
  }).sort((a, b) => (b.createdAt || b.id).localeCompare(a.createdAt || a.id));
}

const missing = 'Not recorded';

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
      .map(w => `${w.key}: ${w.remaining}%`);
    lines.push(`5h remaining: ${readings.join(', ') || 'No usable reading in saved evaluation'}`);
  }
  return lines;
}

export function formatRunSummary(state, checkpointWarning) {
  const { checkpoint, tools } = state;
  const unknownActions = tools && Object.entries(tools)
    .filter(([, tool]) => tool?.status === 'outcome-unknown')
    .map(([id, tool]) => `${id} (${tool.type || 'tool'}, ${tool.status})${tool.command ? `: ${tool.command}` : ''}`);
  const unknownDeliveries = (state.warnings || [])
    .filter(warning => warning.status === 'delivery-outcome-unknown')
    .map(warning => `Turn ${warning.turnId || 'unknown'}${warning.at ? ` at ${warning.at}` : ''}`);
  let checkpointStatus = checkpointWarning;
  if (!checkpointStatus && state.lastTurnCheckpointSaved !== true) {
    checkpointStatus = `Last turn checkpoint status: ${missing}`;
  }
  const initial = checkpoint?.source === 'controller-initial' ? ' (controller initial)' : '';
  const lines = [
    `Run: ${state.id || missing}`,
    `Status: ${state.status || missing}`,
    `Goal: ${state.goal || checkpoint?.goal || missing}`,
    `Checkpoint: ${state.checkpointFile || checkpoint?.at || missing}${initial}`,
    checkpointStatus,
    summaryList('Completed in checkpoint', checkpoint?.completed),
    summaryList('Tests recorded in checkpoint', checkpoint?.tests, missing),
    summaryList('Open in checkpoint', checkpoint?.open),
    summaryList('Uncertain in checkpoint', checkpoint?.uncertain),
    summaryList('Unknown actions', unknownActions),
  ];
  if (unknownDeliveries.length) lines.push(summaryList('Unknown warning deliveries', unknownDeliveries));
  if (state.error) lines.push(`Error: ${state.error}`);
  if (state.needsAttention) lines.push(`Needs attention: ${state.needsAttention}`);
  if (state.config?.weekdayThresholds) lines.push(...savedQuotaSummary(state.limits));
  lines.push(
    'Safe next step: Verify the workspace and check any uncertain outcomes before continuing.',
    `Checkpoint next step: ${checkpoint?.nextStep || missing}`,
  );
  return lines.filter(Boolean).join('\n');
}
