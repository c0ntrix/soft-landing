// Claude Code runs mods in its own JavaScript runtime. Use its last reported
// windows directly. No status-line replacement, shell, direct file access or network calls.
const labels = { five_hour: '5h', seven_day: '7d', spend_limit: 'spend estimate' };
const day = 86400000;

const defaults = {
  five_hour: { warning: 15, pause: 5 },
  seven_day: { warning: 10, pause: 3 },
  spend_limit: { warning: 20, pause: 5 },
};

function select(windows, now, state) {
  if (!Array.isArray(windows) || !Number.isFinite(now)) return;
  const held = {};
  let primary;
  for (const window of windows) {
    const { kind, percentUsed, resetsAt } = window || {};
    if (typeof kind !== 'string' || !Object.hasOwn(labels, kind) || !Number.isFinite(percentUsed) || percentUsed < 0 ||
        (kind !== 'spend_limit' && percentUsed > 100)) continue;
    const reset = typeof resetsAt === 'string' && /^\d{4}-\d\d-\d\dT/.test(resetsAt) ? Date.parse(resetsAt) : NaN;
    // Without a bounded reset a previous response could hold a chat forever.
    const duration = kind === 'five_hour' ? 5 / 24 : kind === 'seven_day' ? 7 : 32;
    if (!Number.isFinite(reset) || reset <= now || reset - now > duration * day + 60000) continue;
    // Compare before subtraction to include fractional thresholds. Duplicate
    // readings contribute only the latest reset that actually triggered a hold.
    const { warning, pause } = state.perWindow ? defaults[kind] : state;
    const urgency = percentUsed + pause >= 100 ? 2 : percentUsed + warning >= 100 ? 1 : 0;
    if (urgency === 2 && (held[kind] == null || reset > held[kind])) held[kind] = reset;
    if (!primary || urgency > primary.urgency || (urgency === primary.urgency &&
        (percentUsed > primary.used || (percentUsed === primary.used && kind < primary.kind)))) {
      primary = { kind, reset, used: percentUsed, urgency };
    }
  }
  if (primary) return { ...primary, held };
}

function valid(warning, pause) {
  return Number.isFinite(warning) && Number.isFinite(pause) && pause >= 0 && pause < warning && warning <= 100;
}

function remainingLabel(used) {
  if (used >= 100) return '0';
  const left = Number((100 - used).toFixed(2));
  if (left === 100 && used > 0) return '<100';
  if (left === 0) return '<0.01';
  // Match the decision's addition. Rounding 10.001 to 10 would
  // make an admitted prompt look as though it should have been held.
  const sum = left + used;
  return (sum === 100 ? '' : sum < 100 ? '>' : '<') + left;
}

function utc(reset) {
  return new Date(reset).toISOString().slice(0, 16).replace('T', ' ') + ' UTC';
}

function describe({ kind, used, reset, held }) {
  const reading = 'Last reported ' + labels[kind] + ' · ' + remainingLabel(used) + '% remaining. Resets ' + utc(reset) + '.';
  const others = Object.keys(held).filter(name => name !== kind || held[name] > reset)
    .sort((a, b) => held[b] - held[a])
    .map(name => labels[name] + ' (resets ' + utc(held[name]) + ')');
  return others.length ? reading + ' Also waiting on ' + others.join(' and ') + '.' : reading;
}

async function read($, state) {
  try {
    const { rateLimits } = await $.session.usage();
    return select(rateLimits, await $.clock.now(), state);
  } catch { /* Missing usage never blocks the conversation. */ }
}

function notify($, text) {
  // Keep the acknowledgement out of the conversation and model context.
  try { $.ui.toast(text); } catch { /* Optional on headless clients. */ }
}

const offline = '\nOpen saved notes in this project\n.soft-landing/runs/<ID>/notes.txt\nCompare files with the status --pick command from setup.';

// The host owns the private store and locks conditional writes across sessions.
// Keep only a bounded set of recent pauses, never chat text or raw paths.
const pauseKey = 'recentPauses';
const maxPauses = 32;
const lifetime = 8 * day; // Keep a weekly hold through the following day.

async function pauseReminder($, state, remember, cwd) {
  let root = cwd;
  let now;
  try {
    if ($.session.root) root = await $.session.root();
    now = await $.clock.now();
  } catch { return false; }
  const recent = at => Number.isSafeInteger(at) && at <= now && now - at < lifetime;
  const prior = state.paused;
  const local = prior && prior.root === root && recent(prior.at);
  const marker = { root, at: now };
  if (remember) state.paused = marker;
  else if (local) delete state.paused;

  let found = false;
  try {
    if (!$.store || !$.session.root || typeof root !== 'string' || !root ||
        typeof state.sessionId !== 'string' || !state.sessionId || !Number.isSafeInteger(now) ||
        await $.session.id() !== state.sessionId) return local;
    const bytes = new TextEncoder().encode(JSON.stringify([state.sessionId, root]));
    const digest = await crypto.subtle.digest('SHA-256', bytes);
    const id = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
    for (let attempt = 0; attempt < 3; attempt++) {
      const { value = [], version } = await $.store.get(pauseKey, { isVersioned: true });
      if (!Number.isSafeInteger(version) || version < 0 || !Array.isArray(value) || value.length > maxPauses ||
          !value.every(row => Array.isArray(row) && row.length === 2 && typeof row[0] === 'string' &&
            /^[a-f0-9]{64}$/.test(row[0]) && Number.isSafeInteger(row[1]))) return local;
      found = value.some(([key, at]) => key === id && recent(at));
      if (!remember && !found) return local && !prior.stored;
      const next = value.filter(([key, at]) => key !== id && recent(at));
      if (remember) next.push([id, now]);
      const result = await $.store.set(pauseKey, next.slice(-maxPauses), { ifVersion: version });
      if (result.isSet) {
        marker.stored = true;
        return found;
      }
      // Never consume a newer pause that arrived during this check.
      if (!remember) return found;
    }
  } catch { /* Denied or unavailable host storage: keep the in-session fallback. */ }
  return found || local;
}

function thresholds(state) {
  if (state.perWindow) {
    const pairs = Object.entries(defaults).map(([kind, pair]) => labels[kind] + ' ' + pair.warning + '%/' + pair.pause + '%');
    return state.scope + 'Checks on for this chat. Warn/pause: ' + pairs.join(', ') + '.';
  }
  return state.scope + 'Checks on for this chat. Warn at ' + state.warning + '% · Pause at ' + state.pause + '%.';
}

const saveRequest = 'Soft Landing, save my place.';
const override = ' Clear any restored draft first. /soft-landing-quota off disables checks for this session. Use /soft-landing-quota on to restore them.';

async function check($, event, next, stateFor, injected, saving) {
  let result = await next(event);
  // Other mods can hide the original prompt for privacy and still allow it to run.
  if (result.block || result.preventContinuation || event.agent_id != null) return result;
  const state = stateFor(event.session_id);
  const prompt = event.hook_event_name === 'UserPromptSubmit';
  // Claude also submits notifications and scheduled wakeups through this hook.
  const direct = prompt && !injected && [undefined, 'user', 'sdk'].includes(event.source);
  // Waiting for an invitation is distinct from an explicit opt-out.
  const message = direct && typeof event.prompt === 'string' ? event.prompt.trim() : '';
  const activationOnly = /^Use Soft Landing\.?$/i.test(message);
  const invited = state.mode === 'waiting' && (activationOnly || /^Use Soft Landing\.\s/i.test(message));
  if (invited) state.mode = 'on';
  if (state.mode !== 'on') return result;
  if (!valid(state.warning, state.pause)) {
    if (direct && !state.invalidShown) {
      state.invalidShown = true;
      notify($, state.scope + 'Invalid thresholds. No automatic pause. ' + help);
    }
    return result;
  }
  const usage = await read($, state);
  // Batches carry the prompt ID, but no source or prompt text.
  let turn = state.turn?.id === event.prompt_id ? state.turn : undefined;
  // Only report loss of a previously usable reading in foreground work.
  // Activation and the status command already report missing quota themselves.
  if (direct || (!prompt && turn?.direct && !turn.activationOnly)) {
    if (!usage && state.hadQuota && !invited && !activationOnly) {
      notify($, 'Soft Landing · Quota unavailable. No automatic pause on this check. Check /usage or ask "' + saveRequest + '"');
    }
    state.hadQuota = Boolean(usage);
  }
  if (usage && usage.urgency === 2) {
    if (prompt) {
      // Never relax the batch stop or assume a model turn can still run.
      if (saving && direct && event.source !== 'sdk' && message === saveRequest &&
          !event.attachments?.length && !result.suppressOriginalPrompt && !result.additionalContext?.length) {
        const hint = 'Save only. Use soft-landing:soft-landing in the original project if local writes are allowed. ' +
          'Do not continue work or retry actions. Omit secrets. Report a confirmed save ID or say the save is unconfirmed.';
        return { ...result, additionalContext: [hint] };
      }
      // An untrusted source can also repeat the exact request. Only tailor the refusal.
      const guidance = typeof event.prompt === 'string' && event.prompt.trim() === saveRequest
        ? ' Check /usage and wait for quota to recover. Review any existing notes offline.'
        : ' Check /usage and submit it again in this chat when quota recovers.' +
          ' To request a save, type "' + saveRequest + '" alone. Claude must still be available.';
      const block = 'Soft Landing held this prompt before it ran. ' + describe(usage) +
        ' This prompt saved nothing.' + guidance + override + offline;
      return { ...result, block, suppressOriginalPrompt: true };
    }
    // Stopping the invitation itself leaves any earlier reminder intact.
    if (!turn?.activationOnly) await pauseReminder($, state, true, event.cwd);
    const stopReason = 'Soft Landing paused after the tool batch. ' + describe(usage) +
      ' A save may be missing. Check /usage and verify unconfirmed actions before continuing.' + override + offline;
    return { ...result, preventContinuation: true, stopReason };
  }
  if (prompt) {
    // Queued polls and messages delivered inside a task leave that task intact.
    if (event.source === 'poll_event' || (!direct && event.prompt_id && turn)) return result;
    turn = { id: event.prompt_id, activationOnly, direct };
    state.turn = turn;
    // A background prompt can have its own ID while foreground work continues.
    if (direct) state.warned = false;
  }
  // The old reading may have expired. Remind the next admitted prompt
  // to verify interrupted work without claiming that quota has reset.
  if (direct && !activationOnly && await pauseReminder($, state, false, event.cwd)) {
    const hint = 'Soft Landing paused after a tool batch in this chat. Only if the user wants to continue that work, ' +
      'use soft-landing:soft-landing to verify the last action before retrying it. A matching save may be missing.';
    result = { ...result, additionalContext: [...(result.additionalContext || []), hint] };
  }
  if (invited || activationOnly) {
    const reading = usage ? describe(usage) : 'Waiting for Claude Code to report quota.';
    notify($, thresholds(state) + ' ' + reading);
  }
  if (!usage) return result;
  if (turn && (turn.activationOnly || !turn.direct)) return result;
  if (state.warned || usage.urgency !== 1) return result;
  state.warned = true;
  const text = 'Soft Landing · ' + describe(usage) +
    ' This turn only, if local writes are allowed, use soft-landing:soft-landing in this chat to save progress ' +
    'at the next safe point in the original project folder. Skip unchanged saves. Omit secrets. Report a confirmed ID ' +
    'or summarize progress and what to verify. Do not retry blindly.';
  return { ...result, additionalContext: [...(result.additionalContext || []), text] };
}

const help = 'Use /soft-landing-quota 30/15 to change this session. Choose 0 to 100, higher number first.';

async function configure($, event, state) {
  const args = event.args.replace(/^[ \t]+|[ \t]+$/g, '');
  if (args && event.origin?.kind === 'plugin') return { text: 'Change thresholds from your chat.' };
  if (args === 'off') {
    state.mode = 'off';
    state.hadQuota = false;
    state.warned = false;
    await pauseReminder($, state, false);
    delete state.paused;
  } else if (args === 'on') state.mode = 'on';
  else if (args) {
    const pair = /^(\d+(?:\.\d+)?)%?[ \t]*\/[ \t]*(\d+(?:\.\d+)?)%?$/.exec(args);
    if (!pair || !valid(Number(pair[1]), Number(pair[2]))) return { text: help };
    state.perWindow = false;
    state.warning = Number(pair[1]);
    state.pause = Number(pair[2]);
    state.mode = 'on';
  }
  if (state.mode === 'waiting') {
    return { text: state.scope + 'Start a prompt with "Use Soft Landing." or run /soft-landing-quota on to enable quota checks in this chat.' };
  }
  if (state.mode === 'off') return { text: state.scope + 'Soft Landing is off for this session. Use /soft-landing-quota on to resume checks.' };
  if (!valid(state.warning, state.pause)) return { text: state.scope + 'Invalid thresholds. No automatic pause. ' + help };
  const usage = await read($, state);
  state.hadQuota = Boolean(usage);
  return { text: thresholds(state) + ' ' + (usage ? describe(usage) : 'Quota unavailable. No automatic pause.') };
}

export function register(on, options = {}) {
  // The host can keep a mod loaded across /clear. Never carry an opt-out
  // or a threshold override over to a different conversation.
  let state;
  function stateFor(id) {
    if (!state || id !== state.sessionId) {
      const selected = options.on_mention_only === true;
      state = {
        sessionId: id,
        // register receives manifest defaults too. Only absent fields opt into window rules.
        perWindow: options.warning_remaining === undefined && options.pause_remaining === undefined,
        warning: options.warning_remaining === undefined ? 20 : options.warning_remaining,
        pause: options.pause_remaining === undefined ? 5 : options.pause_remaining,
        scope: selected ? 'Selected chats by default. ' : 'All chats by default. ',
        mode: selected ? 'waiting' : 'on',
      };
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
  // Claude can omit classic source even for another plugin's asUser prompt.
  // Its enclosing submission keeps the origin. Retain no prompt text.
  let injected = 0, submissions = 0, saving = false;
  try {
    on('prompt.submit', async ($, event, next) => {
      // Only an idle composer submission with no other payload qualifies.
      // Older hosts without this event keep the hold and the explicit off command.
      const external = event.origin && !['composer', 'bridge', 'sdk'].includes(event.origin.kind);
      if (external) injected++;
      submissions++;
      saving = submissions === 1 && event.origin?.kind === 'composer' && event.text?.trim() === saveRequest &&
        !event.command && !event.attachments?.length && !event.context?.length && !event.isMeta && !event.turnId;
      try { return await next(event); }
      finally {
        saving = false;
        submissions--;
        if (external) injected--;
      }
    });
  } catch { /* Older hosts can still report the classic source. */ }
  on('classic.UserPromptSubmit', ($, event, next) => check($, event, next, stateFor, injected > 0, saving));
  on('classic.PostToolBatch', ($, event, next) => check($, event, next, stateFor));
}
