import { fileURLToPath } from 'node:url';

// Use the running Node executable, including the one inside an extracted ZIP.
export function mcpConfig(client, cwd, shareArgs = []) {
  const command = process.execPath;
  const args = [fileURLToPath(new URL('./cli.js', import.meta.url)), 'mcp', '--cwd', cwd, ...shareArgs];
  // Clients can expand templates even in otherwise valid JSON.
  if ([command, ...args].some(s => /[\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]|\$\{|\{(?:file|env):/i.test(s))) {
    throw new Error('Use plain-text app and project paths without configuration placeholders.');
  }
  if (client === 'claude') return { mcpServers: { 'soft-landing': { type: 'stdio', command, args } } };
  if (client === 'opencode') return { mcp: { servers: { soft_landing: { type: 'local', command: [command, ...args] } } } };
  throw new Error('Choose claude or opencode.');
}
