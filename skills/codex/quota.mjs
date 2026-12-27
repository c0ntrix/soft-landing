import { pluginSettings } from '../soft-landing/app/src/config.js';
import { percentage } from '../soft-landing/app/src/limits.js';
import { assess, checkProfile } from '../soft-landing/app/src/plugin-quota.js';
import { readEvent } from './event.mjs';
import { beginCheck, chatEnabled, rememberPause, takePause } from './checks.mjs';

export { checkProfile };

const failure = { systemMessage: 'Soft Landing could not check the default Codex profile. No automatic pause for this event.' };

function describe(window) {
  if (!window) return 'usage blocked.';
  const { remaining, resetsAt, windowDurationMins: minutes } = window;
  const duration = minutes === 300 ? '5h' : minutes === 10080 ? '7d'
    : Number.isSafeInteger(minutes) && minutes > 0 ? minutes + 'm' : '';
  const reset = Number.isFinite(resetsAt) ? ' Resets ' + new Date(resetsAt * 1000).toISOString().slice(0, 16).replace('T', ' ') + ' UTC.' : '';
  return (duration && duration + ' · ') + percentage(remaining, window.usedPercent) + ' remaining.' + reset;
}

function confirmation(window, policy, fiveHourPolicy) {
  const mode = policy.onMentionOnly ? 'Selected chats' : 'All chats';
  const limits = window.profiled ? fiveHourPolicy : policy.config;
  return 'Soft Landing · ' + mode + '\nDefault Codex profile · ' + describe(window) +
    '\nAsk to save at ' + limits.warningRemaining + '% · Hold prompts at ' + limits.handoffRemaining + '%.';
}

function notice(event, { level, window }, { activationOnly, confirmed }) {
  if (level === 'unknown') return failure;
  if (level === 'ok') return confirmed ? { systemMessage: confirmed } : {};
  const critical = level === 'pause';
  const reading = 'Default Codex profile · ' + describe(window);
  const summary = 'Soft Landing · ' + reading;
  if (critical && event === 'UserPromptSubmit') {
    return {
      // The terminal displays both fields on a block. Keep the reading and
      // the recovery instructions together in the reason, exactly once.
      decision: 'block',
      reason: summary +
        '\nThis prompt didn’t run or save progress. Send it again in this chat when quota recovers.' +
        '\nSaved earlier? In the same project folder, use the offline command from setup. It ends in status --pick.',
    };
  }
  if (activationOnly) {
    if (!critical) return { systemMessage: confirmed || summary };
    return {
      systemMessage: summary + ' Asking Codex to pause.',
      hookSpecificOutput: {
        hookEventName: event,
        additionalContext: summary + ' Acknowledge the check and end this turn. Do not start work or write files.',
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
        'to save progress once. Skip an unchanged save. Keep secrets out. Report the ID only on success. ' +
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
    const activationOnly = tool ? cache.activationOnly : context.activationOnly;
    try { cache.remember?.(result.level, activationOnly); } catch { /* Keep the live decision. */ }
    if (tool && cache.notified?.(result.level)) return {};
    const acknowledge = context.activationOnly || (context.invite && policy.onMentionOnly);
    const confirmed = acknowledge && result.window && result.level !== 'pause' &&
      confirmation(result.window, policy, status.fiveHourPolicy);
    const response = notice(event, result, { activationOnly, confirmed });
    if (tool && !activationOnly && result.level === 'pause' && context.foreground !== false) {
      const remembered = context.foreground && rememberPause(env.PLUGIN_DATA, context.session);
      if (!remembered) {
        response.systemMessage += ' After the reset, ask “Use Soft Landing. Check what already ran and continue.”';
      }
    }
    return remind(event, env.PLUGIN_DATA, context, response);
  } finally { cache.release?.(); }
}
