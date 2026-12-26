// Claude Code runs mods in its own JavaScript runtime. Use its last reported
// windows directly. No status-line replacement, shell, files or API calls.
const labels = { five_hour: '5h', seven_day: '7d', spend_limit: 'spend estimate' };
const day = 86400000;

function select(windows, now) {
  if (!Array.isArray(windows) || !Number.isFinite(now)) return;
  let lowest;
  for (const window of windows) {
    const { kind, percentUsed, resetsAt } = window || {};
    if (typeof kind !== 'string' || !Object.hasOwn(labels, kind) || !Number.isFinite(percentUsed) || percentUsed < 0 ||
        (kind !== 'spend_limit' && percentUsed > 100)) continue;
    const reset = typeof resetsAt === 'string' && /^\d{4}-\d\d-\d\dT/.test(resetsAt) ? Date.parse(resetsAt) : NaN;
    // Without a bounded reset a previous response could hold a chat forever.
    const duration = kind === 'five_hour' ? 5 / 24 : kind === 'seven_day' ? 7 : 32;
    if (!Number.isFinite(reset) || reset <= now || reset - now > duration * day + 60000) continue;
    if (!lowest || percentUsed > lowest.used) {
      lowest = { kind, reset, used: percentUsed };
    }
  }
  return lowest;
}

function valid(warning, pause) {
  return Number.isFinite(warning) && Number.isFinite(pause) && pause >= 0 && pause < warning && warning <= 100;
}

function describe({ kind, used, reset }) {
  const remaining = Math.max(0, Math.round((100 - used) * 10) / 10);
  const date = new Date(reset).toISOString().slice(0, 16).replace('T', ' ');
  return 'Last reported ' + labels[kind] + ' · ' + remaining + '% remaining. Resets ' + date + ' UTC.';
}

async function read($) {
  try {
    const { rateLimits } = await $.session.usage();
    return select(rateLimits, await $.clock.now());
  } catch { /* Missing usage never blocks the conversation. */ }
}

async function check($, event, next, stateFor) {
  const result = await next(event);
  if (result.block || result.preventContinuation || result.suppressOriginalPrompt || event.agent_id != null) return result;
  const state = stateFor(event.session_id);
  if (!state.enabled || !valid(state.warning, state.pause)) return result;
  const usage = await read($);
  if (!usage) return result;
  // Compare before subtraction to include fractional thresholds.
  if (usage.used + state.pause >= 100) {
    const reason = 'Soft Landing paused. ' + describe(usage) +
      ' Check /usage before continuing. A checkpoint may be missing.';
    return event.hook_event_name === 'PostToolBatch'
      ? { ...result, preventContinuation: true, stopReason: reason }
      : { ...result, block: reason, suppressOriginalPrompt: true };
  }
  if (usage.used + state.warning < 100) {
    state.warned = undefined;
    return result;
  }
  const key = usage.kind + '/' + usage.reset;
  if (state.warned === key) return result;
  state.warned = key;
  const text = 'Soft Landing · ' + describe(usage) +
    ' For this turn only. If there is progress to preserve and local writes are permitted, use the ' +
    'soft-landing:soft-landing skill to save one concise local checkpoint. Omit secrets. Report the ID ' +
    'only on success. If unconfirmed, summarize progress and the first check here. Do not retry blindly.';
  return { ...result, additionalContext: [...(result.additionalContext || []), text] };
}

const help = 'Use /soft-landing-quota 30/15 to change this session. Choose 0 to 100, higher number first.';

async function configure($, event, state) {
  const args = event.args.trim();
  if (args && event.origin?.kind === 'plugin') return { text: 'Change thresholds from your chat.' };
  if (args === 'off') state.enabled = false;
  else if (args === 'on') state.enabled = true;
  else if (args) {
    const pair = /^(\d+(?:\.\d+)?)\s*\/\s*(\d+(?:\.\d+)?)$/.exec(args);
    if (!pair || !valid(Number(pair[1]), Number(pair[2]))) return { text: help };
    state.warning = Number(pair[1]);
    state.pause = Number(pair[2]);
    state.enabled = true;
    state.warned = undefined;
  }
  if (!state.enabled) return { text: 'Soft Landing is off for this session. Use /soft-landing-quota on to resume checks.' };
  if (!valid(state.warning, state.pause)) return { text: 'Invalid thresholds. No automatic pause. ' + help };
  const usage = await read($);
  const policy = 'Warn at ' + state.warning + '% · Pause at ' + state.pause + '%. ';
  return { text: policy + (usage ? describe(usage) : 'Quota unavailable. No automatic pause.') };
}

export function register(on, options = {}) {
  // The host can keep a mod loaded across /clear. Never carry an opt-out
  // or a threshold override over to a different conversation.
  let state;
  function stateFor(id) {
    if (!state || id !== state.sessionId) {
      state = { sessionId: id, warning: options.warning_remaining ?? 20, pause: options.pause_remaining ?? 10, enabled: true };
    }
    return state;
  }
  on('session.start', async ($, event, next) => {
    await $.command.register({
      name: 'soft-landing-quota', description: 'Show reported usage or change thresholds for this session.',
      argumentHint: '[30/15 | off | on]',
    });
    return next(event);
  });
  on('command.run', { command: 'soft-landing-quota' }, async ($, event) => configure($, event, stateFor(await $.session.id())));
  on('classic.UserPromptSubmit', ($, event, next) => check($, event, next, stateFor));
  on('classic.PostToolBatch', ($, event, next) => check($, event, next, stateFor));
}
