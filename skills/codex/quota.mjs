import { pluginSettings } from '../soft-landing/app/src/config.js';
import { effectiveThresholds, percentage } from '../soft-landing/app/src/limits.js';
import { assess, checkProfile, windowLabels } from '../soft-landing/app/src/plugin-quota.js';
import { readEvent } from './event.mjs';
import { beginCheck, chatEnabled, rememberPause, takePause } from './checks.mjs';

export { checkProfile };

const failure = { systemMessage: 'Soft Landing could not check the default Codex profile. No automatic pause for this event.' };

function chatMode(policy) {
  return policy.onMentionOnly ? 'Selected chats' : 'All chats';
}

function describe(window) {
  if (!window) return 'usage blocked.';
  const { remaining, resetsAt, windowDurationMins: minutes } = window;
  const duration = minutes === 300 ? '5h' : minutes === 10080 ? '7d'
    : Number.isSafeInteger(minutes) && minutes > 0 ? minutes + 'm' : '';
  const reset = Number.isFinite(resetsAt) ? ' Resets ' + new Date(resetsAt * 1000).toISOString().slice(0, 16).replace('T', ' ') + ' UTC.' : '';
  return (duration && duration + ' · ') + percentage(remaining, window.usedPercent) + ' remaining.' + reset;
}

function thresholds(window, policy, fiveHourPolicy) {
  const limits = effectiveThresholds(window, policy.config, fiveHourPolicy);
  return 'Ask to save at ' + limits.warningRemaining + '% · Hold prompts at ' + limits.handoffRemaining + '%.';
}

// A short reset is not a recovery time when another window also holds
// the prompt. Keep the deciding reading first, then the latest other hold.
function report(status, { level, window }, policy) {
  const held = level === 'pause';
  const windows = status.windows ?? [];
  const name = windowLabels(windows);
  const label = w => [name(w), describe(w)].filter(Boolean).join(' · ');
  const rows = [];
  if (policy) rows.push('Soft Landing · ' + chatMode(policy));
  if (!window) rows.push('Default Codex profile · usage blocked.');
  const relevant = held ? windows.filter(w => w.severity === 'handoff') : policy ? windows : [window];
  const first = window ?? relevant.toSorted((a, b) => a.remaining - b.remaining)[0];
  if (first) {
    const profile = held ? 'Default Codex profile\n' : 'Default Codex profile · ';
    const limits = policy && thresholds(first, policy, status.fiveHourPolicy);
    // On short terminals, keep the deciding readings next to the recovery steps.
    if (limits && held) rows.push(limits);
    rows.push((window ? profile : '') + label(first));
    if (limits && !held) rows.push(limits);
    const others = relevant.filter(w => w !== first);
    if (others.length) {
      const [next] = others.sort(held ? (a, b) => (b.resetsAt ?? 0) - (a.resetsAt ?? 0)
        : (a, b) => a.remaining - b.remaining);
      rows.push((held ? 'Also held · ' : '') + label(next));
      if (limits) {
        const second = thresholds(next, policy, status.fiveHourPolicy);
        if (second !== limits) rows.push(second);
      }
      const extra = others.length - 1;
      if (extra) rows.push(extra + (held ? ' more at or below pause.' : extra === 1 ? ' more quota window.' : ' more quota windows.'));
      if (held && relevant.some(w => w.resetsAt == null)) rows.push('Some reset times are unknown.');
    }
  }
  if (status.health === 'unknown') rows.push('Quota readings are incomplete.');
  return rows.join('\n');
}

function notice(event, status, result, { statusOnly, acknowledge, policy, interrupted }) {
  const { level } = result;
  if (level === 'unknown') {
    return acknowledge ? { systemMessage: failure.systemMessage + '\nMode · ' + chatMode(policy) } : failure;
  }
  const critical = level === 'pause';
  const confirmed = acknowledge && report(status, result, policy);
  if (level === 'ok') return confirmed ? { systemMessage: confirmed } : {};
  const summary = 'Soft Landing · ' + report(status, result);
  if (critical && event === 'UserPromptSubmit') {
    const compact = status.windows?.filter(w => w.severity === 'handoff').length > 1;
    // The first invitation in selected mode can itself be a steer.
    // A missing turn in either mode may also mean eviction or expiry.
    const checkEarlier = interrupted || (policy.onMentionOnly && acknowledge);
    const retry = checkEarlier ? 'Check earlier work before retrying.'
      : 'If work began, check what ran.' + (compact ? '' : '\nIf not, resend when quota recovers.');
    return {
      // The terminal displays both fields on a block. Keep the reading and
      // the recovery instructions together in the reason, exactly once.
      decision: 'block',
      reason: (confirmed || summary) +
        '\nThis prompt didn’t run or save.\n' + retry +
        '\n.soft-landing/runs/<ID>/notes.txt\nCheck files with status --pick.',
    };
  }
  if (statusOnly) {
    if (!critical) return { systemMessage: confirmed || summary };
    return {
      systemMessage: summary + ' Asking Codex to pause. If a task was in progress, check what ran before retrying.',
      hookSpecificOutput: {
        hookEventName: event,
        additionalContext: summary + ' If work was already underway before this check, summarize progress, ' +
          'uncertain actions and the next step here. Ask the user to verify the last action before retrying. ' +
          'Otherwise just acknowledge the check. Do not start work or write files. Then end this turn.',
      },
    };
  }
  const action = critical ? 'Save now and end this turn.' : 'Save at the next safe point.';
  return {
    systemMessage: (confirmed || summary) + (critical ? ' Asking Codex to save and pause.' : ' Asking Codex to save progress.'),
    hookSpecificOutput: {
      hookEventName: event,
      additionalContext: summary + ' For this turn only. ' + action +
        ' Only if there is project progress to preserve and local writes are allowed, use the Soft Landing skill ' +
        'to save progress once in the original project folder. Skip an unchanged save. Keep secrets out. Report the ID only on success. ' +
        'If a save is denied, fails or is unconfirmed, summarize progress, uncertain actions and the next step here. ' +
        'Do not retry blindly or start a separate task.' +
        (critical ? ' Do no further project work this turn.' : ''),
    },
  };
}

function remind(event, dir, context, response) {
  if (event !== 'UserPromptSubmit' || !context.foreground || context.activationOnly || response.decision === 'block' ||
      !takePause(dir, context.session)) return response;
  const hint = 'Soft Landing requested a pause in this chat. Only if the user wants to continue that work, ' +
    'use the Soft Landing skill to verify the last action before retrying it. A matching save may be missing.';
  const additionalContext = [hint, response.hookSpecificOutput?.additionalContext].filter(Boolean).join('\n');
  return { ...response, hookSpecificOutput: { hookEventName: event, additionalContext } };
}

export async function quotaHook(event, { env = process.env, input = process.stdin, check = checkProfile, now = Date.now } = {}) {
  if (env.SOFT_LANDING_INTERNAL === '1' || env.SOFT_LANDING_CODEX === 'off') {
    input.resume?.();
    return {};
  }
  if (!['UserPromptSubmit', 'PostToolUse'].includes(event)) return failure;
  let context, policy;
  try { context = await readEvent(event, input); }
  catch { return failure; }
  try { policy = pluginSettings(env); }
  catch {
    const systemMessage = 'Soft Landing could not read its thresholds or activation mode. Check SOFT_LANDING_THRESHOLDS or soft-landing.json. No pause applied.';
    return remind(event, env.PLUGIN_DATA, context, { systemMessage });
  }
  if (policy.onMentionOnly) {
    if (context.oversized) {
      return { systemMessage: 'Soft Landing could not verify activation for an event over 4 MiB. No check this time. To confirm checks, start a short prompt with "Use Soft Landing."' };
    }
    try { if (!chatEnabled(env.PLUGIN_DATA, context.session, context.invite)) return {}; }
    catch { return { systemMessage: 'Soft Landing could not verify activation for this chat. No automatic pause for this event.' }; }
  }
  const tool = event === 'PostToolUse';
  const cache = beginCheck(env.PLUGIN_DATA, context.key, tool, now);
  try {
    if (cache.skip) return {};
    let status, result;
    try {
      status = await check(policy.config);
      result = assess(status);
    } catch { result = { level: 'unknown' }; }
    // A tool can load the skill even when the user gave no task. Only
    // inherit that flag for a matching tool turn, never for a new prompt.
    // Retain the 25% observation band for five hours without raising
    // the save warning. Other windows retain the five-point buffer.
    const nearWarning = (tool || (context.foreground && !context.activationOnly)) && result.level === 'ok' &&
      status.windows.some(w => {
        // Keep the former escalation opportunity without issuing a 20% warning.
        // The cache accepts this only on the first early tool sample.
        if (tool) return w.windowDurationMins === 300 && w.usedPercent >= 80;
        const warning = effectiveThresholds(w, policy.config, status.fiveHourPolicy).warningRemaining;
        return w.usedPercent + Math.max(warning + 5, w.windowDurationMins === 300 ? 25 : 0) >= 100;
      });
    try { cache.remember?.(result.level, tool ? cache.activationOnly : context.activationOnly, nearWarning); }
    catch { /* Keep the live decision. */ }
    const activationOnly = tool ? cache.activationOnly : context.activationOnly;
    if (tool && cache.notified?.(result.level)) return {};
    // A steer can reuse the active turn. Always check admission, but
    // avoid asking for another save at the same warning level.
    const statusOnly = activationOnly ||
      (result.level === 'warning' && cache.activationOnly === false && cache.notified('warning'));
    // A held steer can end a running turn without a final tool result.
    // Only leave a reminder when we recognize work in this turn.
    const interrupted = !tool && context.foreground && cache.activationOnly === false && result.level === 'pause';
    const response = notice(event, status, result, { statusOnly, acknowledge: context.invite, policy, interrupted });
    if (interrupted) rememberPause(env.PLUGIN_DATA, context.session);
    if (tool && !activationOnly && result.level === 'pause' && context.foreground !== false) {
      const remembered = context.foreground && rememberPause(env.PLUGIN_DATA, context.session);
      if (!remembered) {
        response.systemMessage += ' After the reset, ask “Use Soft Landing. Check what already ran and continue.”';
      }
    }
    return remind(event, env.PLUGIN_DATA, context, response);
  } finally { cache.release?.(); }
}
