import { createInterface } from 'node:readline';
import { EventEmitter } from 'node:events';
import { findCodex, spawnAgent, version } from './environment.js';
import { assertSameHome, codexEnv } from './profile.js';
import { codexHome } from './config.js';

export class AppServer extends EventEmitter {
  constructor({ executable = findCodex(), args = [], serverArgs = [], timeoutMs = 30000 } = {}) {
    super();
    this.timeoutMs = timeoutMs;
    this.nextId = 1;
    this.pending = new Map();
    // No shell, API keys, daemon attachment or network listener.
    const env = codexEnv();
    // Managed turns already have a quota monitor. Never start another check
    // from a plugin hook in a server owned by Soft Landing.
    env.SOFT_LANDING_INTERNAL = '1';
    this.expectedHome = codexHome(env);
    // On POSIX a terminal Ctrl+C targets the whole foreground process group.
    // Keep the child alive to receive the controller's orderly pause request.
    this.child = spawnAgent(executable, [...args, 'app-server', '--listen', 'stdio://', ...serverArgs], {
      windowsHide: true, detached: process.platform !== 'win32', stdio: ['pipe', 'pipe', 'pipe'], env,
    });
    this.lines = createInterface({ input: this.child.stdout });
    this.lines.on('line', line => {
      if (this.closed) return;
      let msg;
      try { msg = JSON.parse(line); } catch { this.emit('diagnostic', 'Non-JSON app-server output'); return; }
      if (!msg || typeof msg !== 'object' || Array.isArray(msg)) { this.emit('diagnostic', 'Invalid app-server message'); return; }
      if (msg.method && msg.id !== undefined) this.emit('request', msg);
      else if (msg.method) this.emit('notification', msg);
      else {
        const pending = this.pending.get(msg.id);
        if (!pending) return;
        clearTimeout(pending.timer);
        this.pending.delete(msg.id);
        if (msg.error) pending.reject(Object.assign(new Error(msg.error.message), { code: msg.error.code }));
        else pending.resolve(msg.result);
      }
    });
    this.lines.on('error', error => this.fail(error));
    this.child.stderr.on('error', error => this.fail(error));
    this.child.stderr.on('data', data => this.emit('diagnostic', data.toString()));
    this.child.stdin.on('error', error => this.fail(error));
    this.child.on('error', error => this.fail(error));
    // Either event may arrive first. Drain final notifications and allow a
    // normal exit to report its code, but never wait forever for the other.
    const disconnected = () => this.fail(new Error(`App-server disconnected (${this.child.exitCode ?? this.child.signalCode ?? 'stdout closed'})`));
    const ending = () => {
      if (this.closed) return;
      if (this.child.stdout.readableEnded && (this.child.exitCode !== null || this.child.signalCode !== null)) disconnected();
      else this.disconnectTimer ??= setTimeout(disconnected, 250);
    };
    this.child.stdout.on('end', ending);
    this.child.stdout.on('close', ending);
    this.child.on('exit', ending);
  }
  fail(error) {
    if (this.closed) return;
    this.closed = true;
    clearTimeout(this.disconnectTimer);
    // A spawned server may have acted before its reply was lost. Explicit
    // errors and synchronous send failures already left the pending map.
    const failure = this.child.pid
      ? Object.assign(new Error(error.message, { cause: error }), { code: error.code, uncertain: true })
      : error;
    for (const p of this.pending.values()) { clearTimeout(p.timer); p.reject(failure); }
    this.pending.clear();
    this.emit('disconnect', error);
  }
  send(message) {
    if (this.closed) throw new Error('App-server is disconnected');
    this.child.stdin.write(JSON.stringify(message) + '\n');
  }
  request(method, params = {}) {
    return new Promise((resolve, reject) => {
      const id = this.nextId++;
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(Object.assign(new Error(`${method} timed out; outcome unknown; do not replay automatically`), { uncertain: true }));
      }, this.timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      try { this.send({ id, method, params }); } catch (e) { clearTimeout(timer); this.pending.delete(id); reject(e); }
    });
  }
  async initialize() {
    const result = await this.request('initialize', { clientInfo: { name: 'codex_soft_landing', title: 'Soft Landing', version }, capabilities: {} });
    // Older servers omit codexHome. Never query a different reported profile,
    // even for setup or a new task without a previously saved thread.
    if (result?.codexHome !== undefined) assertSameHome(this.expectedHome, result.codexHome);
    this.send({ method: 'initialized', params: {} });
    return result;
  }
  respond(id, result) { this.send({ id, result }); }
  reject(id, message) { this.send({ id, error: { code: -32601, message } }); }
  close() {
    if (this.closePromise) return this.closePromise;
    this.closePromise = new Promise(resolve => {
      if (this.child.exitCode !== null || this.child.signalCode !== null || !this.child.pid) { resolve(); return; }
      // Some app-servers may be wedged while shutting down. Escalate only
      // for our own still-live process and keep waiting for actual exit.
      const force = setTimeout(() => this.child.kill('SIGKILL'), 2000);
      this.child.once('exit', () => { clearTimeout(force); resolve(); });
      this.child.stdin.end();
      this.child.kill();
      // Exit is awaited before the workspace lock is released.
    }).then(() => {
      // A detached helper can inherit the server's pipes and outlive it.
      this.child.stdout.destroy();
      this.child.stderr.destroy();
    });
    this.fail(new Error('App-server closed'));
    this.lines.close();
    return this.closePromise;
  }
}
