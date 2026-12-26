import { createInterface } from 'node:readline';
import { spawn } from 'node:child_process';
const lines = createInterface({ input: process.stdin });
lines.on('line', line => {
  const m = JSON.parse(line);
  const reply = result => process.stdout.write(JSON.stringify({ id: m.id, result }) + '\n');
  if (m.method === 'initialize') reply({ test: true });
  if (m.method === 'echo') setTimeout(() => reply(m.params), m.params.delay || 0);
  if (m.method === 'notify') {
    process.stdout.write('not json\n');
    process.stdout.write('null\n');
    process.stdout.write(JSON.stringify({ method: 'sample', params: { ok: true } }) + '\n');
    reply({ ok: true });
  }
  if (m.method === 'env') reply({ openai: !!process.env.OPENAI_API_KEY, codex: !!process.env.CODEX_API_KEY });
  if (m.method === 'reject') process.stdout.write(JSON.stringify({ id: m.id, error: { code: -32000, message: 'Rejected' } }) + '\n');
  if (m.method === 'exit') process.exit(4);
  if (m.method === 'exit-with-helper') {
    spawn(process.execPath, ['-e', 'setTimeout(() => {}, 1500)'], {
      stdio: ['ignore', 'inherit', 'inherit'], windowsHide: true,
    }).unref();
    process.exit(18);
  }
  if (m.method === 'stdout-end') process.stdout.end();
  if (m.method === 'ignore-term') {
    process.on('SIGTERM', () => {});
    setInterval(() => {}, 60000);
    reply({ ready: true });
  }
});
