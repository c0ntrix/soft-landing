import { hash } from 'node:crypto';
import { pluginSettings } from '../soft-landing/app/src/config.js';
import { percentage } from '../soft-landing/app/src/limits.js';
import { assess, checkProfile } from '../soft-landing/app/src/plugin-quota.js';
import { beginCheck, chatEnabled, rememberPause, takePause } from './checks.mjs';

export { checkProfile };

const failure = { systemMessage: 'Soft Landing could not check the default Codex profile. No automatic pause for this event.' };
const maxEvent = 4 * 1024 * 1024;

// Keep only hashed identities and an explicit invitation at the very start
// of a user prompt. Never search tool output or store the hook payload.
async function readEvent(event, input) {
  const chunks = [];
  let size = 0;
  for await (const chunk of input) {
    size += chunk.length;
    if (size <= maxEvent) chunks.push(chunk);
  }
  if (size > maxEvent) return { oversized: true };
  const data = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks)));
  if (data?.hook_event_name !== event) throw new Error('Unexpected event');
  const valid = id => typeof id === 'string' && id.length > 0 && id.length < 256;
  if (!valid(data.session_id)) return {};
  const foreground = data.agent_id == null;
  // A child should never throttle the pause notice for the main chat,
  // even when a client reuses its parent's session and turn IDs.
  const key = [data.session_id, data.turn_id];
  if (!foreground) key.push('child');
  return {
    session: hash('sha256', data.session_id),
    foreground,
    key: valid(data.turn_id) ? hash('sha256', JSON.stringify(key)) : undefined,
    invite: event === 'UserPromptSubmit' && foreground && typeof data.prompt === 'string' &&
      /^\s*Use Soft Landing\.(?:\s|$)/i.test(data.prompt),
  };
}

function describe(window) {
  if (!window) return 'usage blocked.';
  const { remaining, resetsAt, windowDurationMins: minutes } = window;
  const duration = minutes === 300 ? '5h' : minutes === 10080 ? '7d'
    : Number.isSafeInteger(minutes) && minutes > 0 ? minutes + 'm' : '';
  const reset = Number.isFinite(resetsAt) ? ' Resets ' + new Date(resetsAt * 1000).toISOString().slice(0, 16).replace('T', ' ') + ' UTC.' : '';
  return (duration && duration + ' · ') + percentage(remaining) + ' remaining.' + reset;
}

function notice(event, level, window) {
  if (level === 'unknown') return failure;
  if (level === 'ok') return {};
  const critical = level === 'pause';
  const summary = 'Soft Landing · Default Codex profile · ' + describe(window);
  if (critical && event === 'UserPromptSubmit') {
    return {
      systemMessage: summary,
      decision: 'block',
      reason: 'Soft Landing held this prompt before it ran. ' + describe(window) +
        ' Submit it again in this chat when quota recovers. No progress was saved by this prompt.',
    };
  }
  const action = critical ? 'Save now and end this turn.' : 'Save at the next safe point.';
  return {
    systemMessage: summary + (critical ? ' Asking Codex to save and pause.' : ' Asking Codex to save progress.'),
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
  if (event !== 'UserPromptSubmit' || !context.foreground || response.decision === 'block' ||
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
      return { systemMessage: 'Soft Landing could not verify activation for an event over 4 MiB. No check this time. To enable checks, start a short prompt with "Use Soft Landing."' };
    }
    try { if (!chatEnabled(env.PLUGIN_DATA, context.session, context.invite)) return {}; }
    catch { return { systemMessage: 'Soft Landing could not verify activation for this chat. No automatic pause for this event.' }; }
  }
  const tool = event === 'PostToolUse';
  const cache = beginCheck(env.PLUGIN_DATA, context.key, tool, now);
  try {
    if (cache.skip) return {};
    let result;
    try { result = assess(await check(policy.config)); }
    catch { result = { level: 'unknown' }; }
    try { cache.remember?.(result.level); } catch { /* Keep the live decision. */ }
    if (tool && cache.notified?.(result.level)) return {};
    const response = context.invite && policy.onMentionOnly && result.level === 'ok'
      ? { systemMessage: 'Soft Landing is checking quota in this chat.' }
      : notice(event, result.level, result.window);
    if (context.foreground && tool && result.level === 'pause') rememberPause(env.PLUGIN_DATA, context.session);
    return remind(event, env.PLUGIN_DATA, context, response);
  } finally { cache.release?.(); }
}
