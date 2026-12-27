import { needsVerification } from './recovery.js';
import { stripVTControlCharacters, styleText } from 'node:util';
import { checkpointWarning, portableTime, reviewDetails, windowLabel } from './runs.js';
import { formatFiveHourPolicy, percentage } from './limits.js';
import { weekdayFormatter } from './config.js';

const labels = {
  created: 'Ready to start', ready: 'Ready to start', 'creating-thread': 'Check thread creation',
  starting: 'Starting', running: 'Running at last save', 'waiting-for-budget': 'Waiting for quota',
  paused: 'Paused', saved: 'Portable', 'turn-completed': 'Turn completed', interrupted: 'Interrupted',
  'needs-attention': 'Needs attention', failed: 'Turn failed', unreadable: 'Cannot read saved state',
};
export function statusLabel(status) {
  return Object.hasOwn(labels, status) ? labels[status] : 'Check saved task';
}

// Only decorate our own labels. Redirected output must stay plain, even
// when color is forced for another program in the same shell.
export function highlight(label, style = 'bold') {
  if (!process.stdout.isTTY || process.env.NO_COLOR !== undefined || process.env.TERM === 'dumb' ||
      process.env.FORCE_COLOR === '0' || !process.stdout.hasColors?.(8)) return label;
  return styleText(style, label, { validateStream: false });
}

// Treat model responses, workspace paths and saved observations as text.
// Never replay terminal commands, invisible direction changes or carriage returns.
export function plain(text) {
  return stripVTControlCharacters(String(text)).replaceAll('\r\n', '\n')
    .replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/g, '');
}

// Removing a direction mark can give two different files the same label.
// Escape after JSON encoding so readers can recover the exact spelling.
export function escapeJsonControls(text) {
  return text.replace(/[\x7f-\x9f\u00ad\u200b\u2028\u2029\u2060-\u206f\ufeff\p{Bidi_Control}]/gu,
    c => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'));
}

export function agentText(message) {
  return plain(message)
    .replace(/^```(?:json)?\s*\n```\s*$/gm, '').trim();
}

let localClock;
export function localTime(when) {
  if (typeof when !== 'string' && typeof when !== 'number') return '';
  const date = new Date(when);
  if (!Number.isFinite(date.getTime())) return '';
  localClock ??= new Intl.DateTimeFormat(undefined, {
    month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit',
  });
  return localClock.format(date);
}

const graphemes = new Intl.Segmenter();
// Estimate two cells for CJK text, fullwidth forms and emoji, including joined emoji.
const wide = /[\p{Script=Han}\p{Script=Hangul}\u2e80-\u33ff\uff01-\uff60\uffe0-\uffe6\p{Emoji_Presentation}\ufe0f]/u;

export function shortGoal(run, width) {
  if (width < 1) return '';
  const text = plain(run.goal || run.error || run.id).replace(/\s+/g, ' ').trim();
  for (const { index, segment } of graphemes.segment(text)) {
    width -= wide.test(segment) ? 2 : 1;
    if (width < 0 || (width === 0 && index + segment.length < text.length)) {
      return text.slice(0, index).trimEnd() + '…';
    }
  }
  return text;
}

// Keep the full ID copyable. On narrow screens give the goal its own line.
export function statusRow(run, columns) {
  const id = plain(run.id).replace(/\s+/g, ' ');
  const date = localTime(run.at);
  const status = statusLabel(run.status);
  let heading = id;
  let room = columns - 1 - id.length;
  if (date) {
    let cells = 2;
    for (const { segment } of graphemes.segment(date)) cells += wide.test(segment) ? 2 : 1;
    if (room >= cells) { heading += '  ' + date; room -= cells; }
  }
  const available = room - status.length - 4;
  if (available >= 16) return heading + '  ' + status + '  ' + shortGoal(run, Math.min(available, 80));
  const space = columns - status.length - 5;
  return heading + '\n  ' + status + (space >= 12 ? '  ' + shortGoal(run, space) : '\n  ' + shortGoal(run, columns - 3));
}

// A saved plan can recommend a second attempt at a write that already landed.
function verifyFirst(state, unknown) {
  return Boolean(unknown > 0 || state.checkpoint?.uncertain?.length || state.unconfirmedResumePrompt ||
    state.pendingResumePrompt || state.needsAttention ||
    state.warnings?.some(warning => warning.status === 'delivery-outcome-unknown'));
}

export function taskPreview(state, files) {
  const { checkpoint } = state;
  const { actions, unknownDeliveries, checkpointStatus, notes, policy } = reviewDetails(state);
  const lines = [];
  const row = (label, text, style) => {
    if (!text) return;
    const width = Math.max(12, label.length + 1);
    const prefix = highlight(label, style) + ' '.repeat(width - label.length);
    lines.push(prefix + plain(text).replaceAll('\n', '\n' + ' '.repeat(width)));
  };
  row(statusLabel(state.status), state.goal || checkpoint?.goal || state.id, ['bold', 'cyan']);
  if (state.goal && checkpoint?.goal !== state.goal) row('Saved goal', checkpoint?.goal);
  row('Earlier guidance', state.priorGuidance);
  row('Unconfirmed guidance', state.unconfirmedResumePrompt, 'yellow');
  row('Pending guidance', state.pendingResumePrompt);
  if (checkpoint?.source === 'controller-initial') row('Saved', 'Original task only');
  else if (state.kind === 'portable') row('Saved', localTime(portableTime(checkpoint?.at)) || 'Date unavailable');
  else row('Saved', localTime(checkpoint?.at));
  lines.push(...notes.map(plain), ...policy.map(plain));
  row('Check', checkpointStatus, 'yellow');
  row('Error', state.error, 'yellow');
  row('Check', state.needsAttention, 'yellow');
  const verify = verifyFirst(state, actions?.length);
  const reviewFiles = files?.some(file => file.status !== 'unchanged');
  // A portable save has no tool history for actions taken after the save.
  const portable = state.kind === 'portable';
  const savedStep = portable || checkpointStatus || verify || reviewFiles;
  const firstNote = lines.length;
  for (const [label, values] of [['Done', checkpoint?.completed], ['Tests', checkpoint?.tests],
    ['Open', checkpoint?.open], ['Uncertain', checkpoint?.uncertain]]) {
    if (Array.isArray(values)) for (const value of values) row(label, value);
  }
  if (savedStep) row('Saved step', checkpoint?.nextStep);
  if (lines.length > firstNote) lines.splice(firstNote, 0, '', highlight('Saved notes'));
  if (files?.length) lines.push('', highlight('Files now'));
  else row('Files', files ? 'No files listed.' : 'File list not recorded.');
  for (const { file, status, reason } of files ?? []) {
    const quoted = escapeJsonControls(JSON.stringify(file));
    const path = /\s/.test(file) || quoted !== '"' + file + '"' ? quoted : file;
    row(status[0].toUpperCase() + status.slice(1), reason ? `${path} (${reason})` : path,
      status === 'unchanged' ? 'bold' : 'yellow');
  }
  lines.push('');
  for (const { id, type, text, shortened } of actions || []) {
    const suffix = actions.length > 1 || shortened || !text ? ` (${id})` : '';
    row('Unconfirmed', (text || type || 'Action') + suffix, 'yellow');
  }
  for (const delivery of unknownDeliveries) row('Unconfirmed', 'Warning delivery for ' + delivery, 'yellow');
  if (verify) row('Next', 'Verify before retrying.', 'cyan');
  else if (reviewFiles) row('Next', 'Check the listed files before following the saved step.', 'cyan');
  else if (portable) row('Next', 'Verify the last action.', 'cyan');
  else if (!savedStep) row('Next', checkpoint?.nextStep, 'cyan');
  return lines.join('\n').trimEnd();
}

function thresholds(config, { warningRemaining, handoffRemaining } = config) {
  return config.mode === 'pause' ? `pause at ${warningRemaining}%`
    : `warn at ${warningRemaining}%, pause at ${handoffRemaining}%`;
}

export function quotaPreview(config, label = 'Quota remaining') {
  const base = `${label}: ${thresholds(config)}`;
  const profile = config.weekdayThresholds;
  if (!profile) return base;
  const day = weekdayFormatter(profile.timeZone).format(Date.now());
  const today = profile.days[day.toLowerCase()];
  const source = today ? 'weekday rule' : 'fallback';
  return `${base}\n5-hour window (${day}, ${profile.timeZone}, ${source}): ${thresholds(config, today || config)}`;
}

export function liveQuota(result, config) {
  const lines = [];
  for (const window of result.windows) {
    const label = windowLabel(window);
    const duplicate = result.windows.some(other => other !== window && windowLabel(other) === label);
    const name = duplicate ? label + ' (' + window.key + ')' : label;
    const reset = Number.isFinite(window.resetsAt) && localTime(window.resetsAt * 1000);
    lines.push(name + '   ' + percentage(window.remaining, window.usedPercent) + ' remaining   ' +
      (reset ? 'Resets ' + reset + ' local time' : 'Reset time unknown'));
  }
  if (result.health === 'blocked') lines.push('Codex reports an account limit.');
  lines.push(...result.issues);
  if (config) lines.push('Thresholds: ' + thresholds(config));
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
    return name + percentage(w.remaining, window?.remaining === w.remaining ? window?.usedPercent : undefined) + ' remaining';
  });
  return plain([...reasons, record.handoff ? 'Pause requested' : 'Save requested'].join('   '));
}

export function taskResult(state, menu) {
  const lines = [menu ? statusLabel(state.status) : 'Run ' + state.id + ': ' + state.status + '.'];
  const warning = checkpointWarning(state);
  if (warning) lines.push(warning);
  if (state.needsAttention) lines.push(state.needsAttention);
  if (state.error) lines.push(state.error);
  const unknown = Object.values(state.tools || {}).filter(needsVerification).length;
  if (unknown) lines.push('Unconfirmed actions: ' + unknown + '. Check their outcomes before continuing.');
  if (state.status === 'paused') {
    if (state.checkpoint?.nextStep && !warning && !verifyFirst(state, unknown)) {
      lines.push('Next step: ' + state.checkpoint.nextStep);
    }
    lines.push(menu ? 'Choose 4 to review this task and resume when ready.'
      : 'Review with status --run ' + state.id + ' --summary before using resume --run ' + state.id + '.');
  } else if (state.status !== 'turn-completed' || warning || unknown) {
    lines.push(menu ? 'Choose 4 to inspect the saved task.' : 'Inspect with status --run ' + state.id + ' --summary.');
  }
  return plain(lines.join('\n'));
}
