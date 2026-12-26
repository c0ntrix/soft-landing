import { pipeline } from 'node:stream/promises';
import { version } from './environment.js';
import { jsonFieldError } from './inputs.js';

// The March 2025 revision requires JSON-RPC batches, which we do not accept.
const legacy = ['2025-11-25', '2025-06-18', '2024-11-05'];
const current = '2026-07-28';
const supported = [current, ...legacy];
const serverInfo = { name: 'soft-landing', version };
const capabilities = { tools: {} };
const cache = { ttlMs: 0, cacheScope: 'private' };
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const clientInfo = value => object(value) && typeof value.name === 'string' && typeof value.version === 'string';
const error = (id, code, message, data) => ({ jsonrpc: '2.0', id, error: { code, message, data } });

// Bound memory even without a newline. Discard the whole oversized frame, never
// interpret its suffix or an unterminated frame at EOF as a checkpoint write.
async function* frames(input) {
  const line = Buffer.alloc(1024 * 1024);
  let length = 0;
  for await (const chunk of input) {
    const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    for (let start = 0; start < bytes.length;) {
      const newline = bytes.indexOf(10, start);
      const end = newline < 0 ? bytes.length : newline;
      if (length + end - start <= line.length) bytes.copy(line, length, start, end);
      length += end - start;
      if (newline >= 0) {
        if (length) yield length <= line.length ? line.subarray(0, length) : null;
        length = 0;
      }
      start = end + 1;
    }
  }
}

// Only the initialization-based revisions have connection state. Process
// checkpoint operations in order and let the pipes apply backpressure.
export async function serveMcp({ tools, call, input = process.stdin, output = process.stdout }) {
  const decoder = new TextDecoder('utf-8', { fatal: true });
  const recentCalls = [];
  let phase = 'new';

  async function handle(line) {
    if (!line) return error(undefined, -32600, 'Message exceeds 1 MiB');
    let text, message;
    try { text = decoder.decode(line); message = JSON.parse(text); }
    catch { return error(undefined, -32700, 'Parse error'); }

    if (!object(message)) return error(undefined, -32600, 'Invalid request');
    const { id, method, params = {} } = message;
    const duplicate = jsonFieldError(text, message);
    // A repeated envelope field may be the request ID itself.
    if (duplicate === 'root') return id === undefined ? undefined : error(undefined, -32600, 'Duplicate request field');
    const validId = typeof id === 'string' || Number.isSafeInteger(id);
    if (message.jsonrpc !== '2.0' || typeof method !== 'string' || 'result' in message || 'error' in message ||
        (id !== undefined && !validId)) return error(validId ? id : undefined, -32600, 'Invalid request');
    if (duplicate) return id === undefined ? undefined : error(id, -32602, 'Duplicate parameter field');
    const validParams = object(params) && (params._meta === undefined || object(params._meta));
    if (id === undefined) {
      if (validParams && method === 'notifications/initialized' && phase === 'starting') phase = 'ready';
      return;
    }
    if (!validParams) return error(id, -32602, 'Invalid params');

    const meta = params._meta ?? {};
    const requested = meta['io.modelcontextprotocol/protocolVersion'];
    const client = meta['io.modelcontextprotocol/clientInfo'];
    const features = meta['io.modelcontextprotocol/clientCapabilities'];
    const modern = requested !== undefined || features !== undefined || method === 'server/discover';
    const result = value => ({ jsonrpc: '2.0', id, result: modern
      ? { resultType: 'complete', _meta: { 'io.modelcontextprotocol/serverInfo': serverInfo }, ...value }
      : value });
    if (modern) {
      if (typeof requested !== 'string' || !object(features) || (client !== undefined && !clientInfo(client))) {
        return error(id, -32602, 'Invalid MCP request metadata');
      }
      if (requested !== current) return error(id, -32022, 'Unsupported protocol version', { supported, requested });
      if (method === 'server/discover') return result({ supportedVersions: supported, capabilities, ...cache });
    } else if (method === 'initialize') {
      if (phase !== 'new') return error(id, -32600, 'Already initialized');
      const { protocolVersion } = params;
      if (typeof protocolVersion !== 'string' || !clientInfo(params.clientInfo) || !object(params.capabilities)) {
        return error(id, -32602, 'Invalid initialization parameters');
      }
      phase = 'starting';
      return result({ protocolVersion: legacy.includes(protocolVersion) ? protocolVersion : legacy[0], capabilities, serverInfo });
    }
    if (!modern && method === 'ping') return result({});
    if (method !== 'tools/list' && method !== 'tools/call') return error(id, -32601, 'Method not found');
    if (!modern && phase !== 'ready') return error(id, -32602, 'Initialize the server first');
    if (method === 'tools/list') {
      if (params.cursor !== undefined) return error(id, -32602, 'Invalid cursor');
      return result(modern ? { tools, ...cache } : { tools });
    }

    const { name, arguments: args = {} } = params;
    if (typeof name !== 'string' || !object(args) || params.task !== undefined) return error(id, -32602, 'Invalid tool parameters');
    if (!tools.some(tool => tool.name === name)) return error(id, -32602, 'Unknown tool');
    // Bound disk work per stdio server while keeping discovery and pings available.
    const now = performance.now();
    while (recentCalls.length && recentCalls[0] <= now - 1000) recentCalls.shift();
    if (recentCalls.length >= 10) {
      return result({ content: [{ type: 'text', text: 'Too many checkpoint calls. Wait one second before trying again.' }], isError: true });
    }
    recentCalls.push(now);
    try {
      return result({ content: [{ type: 'text', text: await call(name, args) }], isError: false });
    } catch (failure) {
      return result({ content: [{ type: 'text', text: failure.message }], isError: true });
    }
  }

  await pipeline(input, frames, async function* (lines) {
    for await (const line of lines) {
      const reply = await handle(line);
      if (reply) yield JSON.stringify(reply) + '\n';
    }
  }, output, { end: false });
}
