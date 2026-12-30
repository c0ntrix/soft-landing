import { needsVerification } from './recovery.js';
import { styleText } from 'node:util';
import { plain, escapeJsonControls, reviewPrompt } from './text.js';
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

export { plain, escapeJsonControls };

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
  return shorten(plain(run.goal || run.error || run.id).replace(/\s+/g, ' ').trim(), width);
}

function shorten(text, width) {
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

// Count wrapped rows too. Stop measuring once a separate overview is useful.
export function previewOverflows(text, columns, rows) {
  for (const line of plain(text).split('\n')) {
    if (--rows < 0) return true;
    let room = columns;
    for (const { segment } of graphemes.segment(line)) {
      const cells = wide.test(segment) ? 2 : 1;
      if (room < cells) {
        if (--rows < 0) return true;
        room = columns;
      }
      room -= cells;
    }
  }
  return false;
}

export function taskOverview(state, files, columns) {
  const { checkpoint, lastTurnCheckpointSaved, lastTurnId } = state;
  const { actions, checkpointStatus } = reviewDetails(state);
  const lines = [state.kind === 'portable' ? 'Selected save' : 'Selected task', plain(state.id)];
  const row = (label, value, path = false) => {
    const prefix = label.padEnd(12);
    const text = path ? displayPath(value) : plain(value).replace(/\s+/g, ' ').trim();
    lines.push(prefix + shorten(text, columns - prefix.length - 1));
  };
  // Keep the selected task visible even when the agent saved a more general goal.
  const goal = shortGoal({ goal: state.goal || checkpoint?.goal || state.id }, columns - 7);
  lines.push('Goal  ' + goal);
  if (state.status === 'waiting-for-budget') row('Prompt', 'Held before dispatch');
  if (state.kind === 'portable') row('Save', 'Portable notes on disk');
  else if (lastTurnCheckpointSaved && checkpoint?.source === 'agent') row('Save', 'Last turn saved locally');
  else {
    const requested = lastTurnId && state.warnings?.some(w => w.turnId === lastTurnId && w.status === 'accepted');
    row('Save', requested ? 'Requested, unconfirmed' : 'No confirmed new save');
  }
  if (checkpointStatus || state.needsAttention) row('Check', 'See warnings in details');
  for (const [label, values] of [['Done', checkpoint?.completed], ['Tests', checkpoint?.tests],
    ['Uncertain', checkpoint?.uncertain]]) {
    if (Array.isArray(values) && values.length) row(label, values[0] + (values.length > 1 ? ' …' : ''));
  }
  if (actions?.length) {
    const tool = state.tools[actions[0].id];
    row('Unconfirmed', tool.command || tool.target || tool.type || 'Action');
  }
  const changes = files?.filter(f => f.status !== 'unchanged') || [];
  for (const { status, file } of changes.slice(0, 3)) {
    row(status[0].toUpperCase() + status.slice(1), file, true);
  }
  if (changes.length > 3) row('Files', (changes.length - 3) + ' more to check');
  if (!changes.length) row('Files', files?.length ? 'Listed files unchanged' : 'No files checked');
  row('Next', verifyFirst(state, actions?.length) ? 'Verify before retrying.' :
    changes.length ? 'Check listed files first.' : state.kind === 'portable' ? 'Verify the last action.' : 'Review details first.');
  return lines.join('\n');
}

function displayPath(file) {
  const quoted = escapeJsonControls(JSON.stringify(file));
  return /\s/.test(file) || quoted !== '"' + file + '"' ? quoted : file;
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
    const path = displayPath(file);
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

export function thresholds(config, { warningRemaining, handoffRemaining } = config) {
  return config.mode === 'pause' ? `pause at ${warningRemaining}%`
    : `warn at ${warningRemaining}%, pause at ${handoffRemaining}%`;
}

export function thresholdSummary(config) {
  const pairs = config.windowThresholds;
  if (!pairs) return thresholds(config);
  return '5h ' + thresholds(config, pairs.fiveHour ?? config) +
    ' | 7d ' + thresholds(config, pairs.weekly ?? config) + ' | other ' + thresholds(config);
}

export function quotaPreview(config, label = 'Quota remaining') {
  const base = label + ': ' + thresholdSummary(config);
  const profile = config.weekdayThresholds;
  if (!profile) return base;
  const day = weekdayFormatter(profile.timeZone).format(Date.now());
  const today = profile.days[day.toLowerCase()];
  const source = today ? 'weekday rule' : 'fallback';
  return `${base}\n5-hour window (${day}, ${profile.timeZone}, ${source}): ${thresholds(config, today ?? config.windowThresholds?.fiveHour ?? config)}`;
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
  if (config) lines.push('Thresholds: ' + thresholdSummary(config));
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

// The project path and copy instructions can displace even a short review.
// Keep saved text outside the copyable request.
export function reviewCopy(state, { details, files }, warning, prefix, returnPrompt = '') {
  const copy = reviewPrompt(state.id);
  const alternative = returnPrompt ? '\nOr use review_checkpoint via MCP.' : '';
  const normal = copy + (alternative ? '\n' + alternative : '');
  const { isTTY, columns = 80, rows = 24 } = process.stdout;
  const overflows = text => previewOverflows(text + '\n' + returnPrompt, columns, rows);
  if (!isTTY || !overflows([details, prefix, warning?.full, normal].filter(Boolean).join('\n'))) return normal;

  const { checkpoint } = state;
  const uncertain = checkpoint.uncertain || [];
  const changed = files.filter(f => f.status !== 'unchanged');
  const next = verifyFirst(state, false) ? 'Verify before retrying.' :
    changed.length ? 'Check listed files first.' : 'Verify the last action.';
  const lines = ['Goal  ' + plain(state.goal || checkpoint.goal).replace(/\s+/g, ' ')];
  if (uncertain.length) lines.push('Uncertain  ' + plain(uncertain.join(' · ')).replace(/\s+/g, ' '));
  if (changed.length) {
    const { status, file } = changed[0];
    lines.push(status[0].toUpperCase() + status.slice(1) + '  ' + displayPath(file) + (changed.length > 1 ? ' …' : ''));
  }
  if (warning?.compact) lines.push(warning.compact);
  lines.push('Next  ' + next);
  const summary = lines.join('\n');
  if (!overflows(summary + '\n' + normal)) return summary + '\n' + normal;
  // Move the optional MCP hint above the recap before shortening any text.
  const brief = overflows(summary + '\n' + copy)
    ? lines.map(line => shorten(line, columns - 1)).join('\n') : summary;
  return [alternative, brief, copy].filter(Boolean).join('\n');
}
