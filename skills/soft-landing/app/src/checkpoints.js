import { jsonFieldError } from './inputs.js';

const open = '<soft-landing-checkpoint>';
const close = '</soft-landing-checkpoint>';

/**
 * @typedef {{goal: string, nextStep: string, completed: string[], files: string[],
 *   tests: string[], open: string[], uncertain: string[]}} AgentCheckpoint
 * @typedef {{checkpoint: AgentCheckpoint, error?: never} | {error: string, checkpoint?: never}} CheckpointBlock
 */

/**
 * @param {string} body
 * @returns {CheckpointBlock}
 */
function decode(body) {
  let value;
  try { value = JSON.parse(body); }
  catch { return { error: 'Progress note must contain valid JSON' }; }
  for (const key of ['goal', 'nextStep']) {
    if (typeof value?.[key] !== 'string' || !value[key].trim()) return { error: 'Progress note lacks ' + key };
  }
  for (const key of ['completed', 'files', 'tests', 'open', 'uncertain']) {
    if (!Array.isArray(value[key]) || value[key].some(item => typeof item !== 'string')) {
      return { error: 'Progress note requires a list of strings for ' + key };
    }
  }
  if (jsonFieldError(body, value)) return { error: 'Progress note must include each field only once' };
  return { checkpoint: value };
}

/**
 * Keep valid and invalid attempts in message order. The same boundaries
 * determine what the terminal displays and what the controller saves.
 * @param {unknown} message
 * @returns {{text: string, blocks: CheckpointBlock[]}}
 */
export function parseAgentMessage(message) {
  if (typeof message !== 'string') return { text: '', blocks: [{ error: 'Progress note must be text' }] };
  const blocks = [];
  let text = '', offset = 0;
  for (let start; (start = message.indexOf(open, offset)) >= 0;) {
    text += message.slice(offset, start);
    const body = start + open.length;
    let end = body, quoted = false;
    for (; end < message.length; end++) {
      const char = message[end];
      if (char === '\\' && quoted) end++;
      else if (char === '"') quoted = !quoted;
      else if (char === '<') {
        if (!quoted && message.startsWith(close, end)) break;
        // A new object with an unescaped key cannot be inside a JSON
        // string. Recover even if a preceding block lost a closing quote.
        if (message.startsWith(open, end) && (!quoted || /^\s*\{\s*"\w/.test(message.slice(end + open.length)))) break;
      }
    }
    const closed = message.startsWith(close, end);
    blocks.push(closed ? decode(message.slice(body, end)) : { error: 'Progress note lacks a closing tag' });
    offset = closed ? end + close.length : end;
  }
  return { text: text + message.slice(offset), blocks };
}
