import { stripVTControlCharacters } from 'node:util';
import { checkpointWarning, windowLabel } from './runs.js';
import { formatFiveHourPolicy } from './limits.js';

const labels = {
  created: 'Ready to start', ready: 'Ready to start', 'creating-thread': 'Check thread creation',
  starting: 'Starting', running: 'Running at last save', 'waiting-for-budget': 'Waiting for quota',
  paused: 'Paused', 'turn-completed': 'Turn completed', interrupted: 'Interrupted',
  'needs-attention': 'Needs attention', failed: 'Turn failed', unreadable: 'Cannot read saved state',
};
export function statusLabel(status) {
  return Object.hasOwn(labels, status) ? labels[status] : 'Check saved task';
}

// Treat model responses, workspace paths and saved observations as text.
// Never replay terminal commands, invisible direction changes or carriage returns.
export function plain(text) {
  return stripVTControlCharacters(String(text)).replaceAll('\r\n', '\n')
    .replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/g, '');
}

export function agentText(message) {
  return plain(message)
    .replace(/<soft-landing-checkpoint>[\s\S]*?<\/soft-landing-checkpoint>/g, '')
    .replace(/^```(?:json)?\s*\n```\s*$/gm, '').trim();
}

export function localTime(when) {
  if (when == null || !Number.isFinite(new Date(when).getTime())) return '';
  return new Date(when).toLocaleString(undefined, {
    month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit',
  });
}

function percentage(value) {
  return Number(value.toFixed(8)) + '%';
}

export function liveQuota(result) {
  const lines = [];
  for (const window of result.windows) {
    const label = windowLabel(window);
    const duplicate = result.windows.some(other => other !== window && windowLabel(other) === label);
    const name = duplicate ? label + ' (' + window.key + ')' : label;
    const reset = Number.isFinite(window.resetsAt) && localTime(window.resetsAt * 1000);
    lines.push(name + '   ' + percentage(window.remaining) + ' remaining   ' +
      (reset ? 'Resets ' + reset + ' local time' : 'Reset time unknown'));
  }
  if (result.health === 'blocked') lines.push('Codex reports an account limit.');
  lines.push(...result.issues);
  const policy = formatFiveHourPolicy(result.fiveHourPolicy);
  if (policy) lines.push(policy + (result.windows.some(w => w.profiled) ? '' : ' | no usable 5h reading'));
  return plain(lines.join('\n'));
}

export function quotaNotice(record, limits) {
  const reasons = record.warnings.map(w => {
    if (w.key === 'user') return 'Ctrl+C';
    if (w.key === 'data') return w.reason || 'Quota unavailable';
    const window = limits?.windows.find(item => item.key === w.key);
    const name = window ? windowLabel(window) + '   ' : '';
    return name + percentage(w.remaining) + ' remaining';
  });
  return plain([...reasons, record.handoff ? 'Pause requested' : 'Checkpoint requested'].join('   '));
}

export function taskResult(state, menu) {
  const lines = [menu ? statusLabel(state.status) : 'Run ' + state.id + ': ' + state.status + '.'];
  const warning = checkpointWarning(state);
  if (warning) lines.push(warning);
  if (state.needsAttention) lines.push(state.needsAttention);
  if (state.error) lines.push(state.error);
  const unknown = Object.values(state.tools || {}).filter(item => item.status === 'outcome-unknown').length;
  if (unknown) lines.push('Unconfirmed actions: ' + unknown + '. Check their outcomes before continuing.');
  if (state.status === 'paused') {
    if (state.checkpoint?.nextStep && !warning) lines.push('Next step: ' + state.checkpoint.nextStep);
    lines.push(menu ? 'Choose 4 to review this task and resume when ready.'
      : 'Review with status --run ' + state.id + ' --summary before using resume --run ' + state.id + '.');
  } else if (state.status !== 'turn-completed' || warning || unknown) {
    lines.push(menu ? 'Choose 4 to inspect the saved task.' : 'Inspect with status --run ' + state.id + ' --summary.');
  }
  return plain(lines.join('\n'));
}
