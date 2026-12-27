import { hash } from 'node:crypto';

const maxEvent = 4 * 1024 * 1024;

// A tool can return an image or a large patch. If the event exceeds our
// buffer, elide long string contents and let JSON.parse read the structure.
// Even with JSON escapes, any supported ID fits within 2 KiB. Never do this
// to prompts, where truncation could change the meaning of an invitation.
function toolEnvelope() {
  const maxString = 2048;
  // A string at the end may still be discarded once we see its closing quote.
  const bytes = Buffer.allocUnsafe(maxEvent + maxString);
  const utf8 = new TextDecoder('utf-8', { fatal: true });
  const escapes = Buffer.from('"\\/bfnrtu');
  const hex = Buffer.from('0123456789abcdefABCDEF');
  let length = 0, stringBytes = -1, escaped = false, digits = 0, invalid = false;
  return {
    add(chunk) {
      if (invalid) return;
      // Validate even discarded text. A broken tool result must not turn
      // into a valid event for a selected conversation.
      try { utf8.decode(chunk, { stream: true }); }
      catch { invalid = true; return; }
      for (const byte of chunk) {
        if (length === bytes.length || (digits && !hex.includes(byte)) ||
            (escaped && !escapes.includes(byte)) || (stringBytes >= 0 && byte < 0x20)) {
          invalid = true;
          return;
        }
        if (digits) digits--;
        if (escaped && byte === 0x75) digits = 4;
        if (byte === 0x22 && !escaped) {
          if (stringBytes > maxString) length -= maxString;
          stringBytes = stringBytes === -1 ? 0 : -1;
        } else if (stringBytes !== -1) {
          escaped = byte === 0x5c && !escaped;
          if (++stringBytes > maxString) continue;
        }
        bytes[length++] = byte;
      }
    },
    finish() {
      if (invalid || length > maxEvent) return;
      try { utf8.decode(); } catch { return; }
      return bytes.subarray(0, length);
    },
  };
}

// Keep only hashed identities and an explicit invitation at the very start
// of a user prompt. Never search tool output or store the hook payload.
export async function readEvent(event, input) {
  const chunks = [];
  let size = 0, envelope;
  for await (const chunk of input) {
    size += chunk.length;
    if (size <= maxEvent) chunks.push(chunk);
    else if (event === 'PostToolUse') {
      if (!envelope) {
        envelope = toolEnvelope();
        chunks.forEach(envelope.add);
        chunks.length = 0;
      }
      envelope.add(chunk);
    }
  }
  const bytes = size > maxEvent ? envelope?.finish() : Buffer.concat(chunks);
  if (!bytes) return { oversized: true };
  let data;
  try { data = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)); }
  catch (error) {
    if (envelope) return { oversized: true };
    throw error;
  }
  if (data?.hook_event_name !== event) throw new Error('Unexpected event');
  const valid = id => typeof id === 'string' && id.length > 0 && id.length < 256;
  if (!valid(data.session_id)) return {};
  const foreground = data.agent_id == null;
  const prompt = foreground && event === 'UserPromptSubmit' && typeof data.prompt === 'string' ? data.prompt.trim() : '';
  const activationOnly = /^Use Soft Landing\.?$/i.test(prompt);
  // A child should never throttle the pause notice for the main chat,
  // even when a client reuses its parent's session and turn IDs.
  const key = [data.session_id, data.turn_id];
  if (!foreground) key.push('child');
  return {
    session: hash('sha256', data.session_id),
    foreground,
    key: valid(data.turn_id) ? hash('sha256', JSON.stringify(key)) : undefined,
    activationOnly,
    invite: activationOnly || /^Use Soft Landing\.\s/i.test(prompt),
  };
}
