import { hash } from 'node:crypto';
import { realpathSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { pluginThresholds } from '../soft-landing/app/src/config.js';
import { percentage } from '../soft-landing/app/src/limits.js';
import { assess, checkProfile } from '../soft-landing/app/src/plugin-quota.js';
import { beginCheck } from './checks.mjs';

export { checkProfile };

const failure = { systemMessage: 'Soft Landing could not check the default Codex profile. No automatic pause for this event.' };
const maxEvent = 4 * 1024 * 1024;

// Hooks receive full prompts and tool results. Discard the body after picking
// the two opaque IDs. Never put payloads or diagnostics in the output or cache.
async function turnKey(event, input) {
  const chunks = [];
  let size = 0;
  for await (const chunk of input) {
    size += chunk.length;
    if (size <= maxEvent) chunks.push(chunk);
  }
  if (size > maxEvent) return;
  const data = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks)));
  if (data?.hook_event_name !== event) throw new Error('Unexpected event');
  const ids = [data.session_id, data.turn_id];
  if (ids.every(id => typeof id === 'string' && id.length > 0 && id.length < 256)) {
    return hash('sha256', JSON.stringify(ids));
  }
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
        ' Submit it again in this chat when quota recovers. No new checkpoint was made.',
    };
  }
  const action = critical ? 'Save now and end this turn.' : 'Save at the next safe point.';
  return {
    systemMessage: summary + (critical ? ' Asking Codex to save and pause.' : ' Asking Codex to save progress.'),
    hookSpecificOutput: {
      hookEventName: event,
      additionalContext: summary + ' For this turn only. ' + action +
        ' Only if there is project progress to preserve and local writes are allowed, use the Soft Landing skill ' +
        'to save one concise checkpoint. Skip an unchanged save. Keep secrets out. Report the ID only on success. ' +
        'If a save is denied, fails or is unconfirmed, summarize progress, uncertain actions and the next step here. ' +
        'Do not retry blindly or start a separate task.' +
        (critical ? ' Do no further project work this turn.' : ''),
    },
  };
}

export async function quotaHook(event, { env = process.env, input = process.stdin, check = checkProfile, now = Date.now } = {}) {
  if (env.SOFT_LANDING_INTERNAL === '1' || env.SOFT_LANDING_CODEX === 'off') {
    input.resume?.();
    return {};
  }
  if (!['UserPromptSubmit', 'PostToolUse'].includes(event)) return failure;
  let key, policy;
  try { key = await turnKey(event, input); }
  catch { return failure; }
  try { policy = pluginThresholds(env); }
  catch { return { systemMessage: 'Soft Landing could not read its thresholds. Check SOFT_LANDING_THRESHOLDS or soft-landing.json. No pause applied.' }; }
  const tool = event === 'PostToolUse';
  const cache = beginCheck(env.PLUGIN_DATA, key, tool, now);
  try {
    if (cache.skip) return {};
    let result;
    try { result = assess(await check(policy)); }
    catch { result = { level: 'unknown' }; }
    try { cache.remember?.(result.level); } catch { /* Keep the live decision. */ }
    if (tool && cache.notified?.(result.level)) return {};
    return notice(event, result.level, result.window);
  } finally { cache.release?.(); }
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  const result = await quotaHook(process.argv[2]).catch(() => failure);
  process.stdout.write(JSON.stringify(result));
}
