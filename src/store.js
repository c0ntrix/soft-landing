import { existsSync, mkdirSync, writeFileSync, readFileSync, renameSync, openSync, closeSync, fsyncSync, appendFileSync, unlinkSync, statSync, lstatSync, realpathSync, constants } from 'node:fs';
import { resolve, relative, isAbsolute, join, dirname } from 'node:path';
import { randomUUID, createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';

export function atomicJson(file, value) {
  mkdirSync(resolve(file, '..'), { recursive: true });
  const temp = `${file}.${randomUUID()}.tmp`;
  const fd = openSync(temp, 'wx');
  try { writeFileSync(fd, JSON.stringify(value, null, 2) + '\n'); fsyncSync(fd); } finally { closeSync(fd); }
  renameSync(temp, file);
}
export function alive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); return true; } catch (e) { return e.code !== 'ESRCH'; }
}
export function acquireLock(cwd) {
  const root = join(cwd, '.soft-landing'); mkdirSync(root, { recursive: true });
  const file = join(root, 'controller.lock');
  let fd;
  try { fd = openSync(file, 'wx'); } catch (e) {
    if (e.code === 'EEXIST') throw new Error('Workspace locked. Inspect status; use unlock only after the previous controller and its app-server have stopped.');
    throw e;
  }
  const token = randomUUID();
  const update = childPid => { writeFileSync(file, JSON.stringify({ pid: process.pid, childPid, token })); };
  closeSync(fd); update(null);
  return { update, release() { const current = JSON.parse(readFileSync(file, 'utf8')); if (current.token === token) unlinkSync(file); } };
}
export function unlock(cwd) {
  const file = join(cwd, '.soft-landing/controller.lock');
  const lock = JSON.parse(readFileSync(file, 'utf8'));
  if (alive(lock.pid) || alive(lock.childPid)) throw new Error('Controller or app-server PID is still alive; unlock refused.');
  unlinkSync(file);
}
const maxCheckpointFiles = 200;
const maxCheckpointFileBytes = 5 * 1024 * 1024;

function outsideWorkspace(cwd, path) {
  const rel = relative(cwd, path);
  return rel.startsWith('..') || isAbsolute(rel);
}

function fileFingerprint(cwd, path) {
  if (outsideWorkspace(cwd, path)) return 'outside workspace; inspect manually';
  try {
    const actualPath = realpathSync(path);
    if (outsideWorkspace(cwd, actualPath)) return 'symlink outside workspace; inspect manually';
    const stat = statSync(actualPath);
    if (!stat.isFile() || stat.size > maxCheckpointFileBytes) return 'directory or >5 MB; inspect manually';
    const file = readFileSync(actualPath, { flag: constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK });
    if (file.length > maxCheckpointFileBytes) return 'directory or >5 MB; inspect manually';
    return { sha256: createHash('sha256').update(file).digest('hex'), bytes: file.length };
  } catch (error) {
    return error.code === 'ENOENT' ? 'missing' : 'unreadable';
  }
}

// An absent target can also be reached through a dangling or external symlink.
function missingInsideWorkspace(cwd, path) {
  for (let ancestor = path; ancestor !== cwd; ancestor = dirname(ancestor)) {
    try {
      lstatSync(ancestor);
    } catch (error) {
      if (error.code === 'ENOENT') continue;
      return false;
    }
    try { return !outsideWorkspace(cwd, realpathSync(ancestor)); }
    catch { return false; }
  }
  return true;
}

export function compareCheckpointFiles(cwd, checkpoint) {
  if (!Array.isArray(checkpoint?.files)) return null;
  const saved = checkpoint.actualState?.files;
  return checkpoint.files.map((file, index) => {
    const label = JSON.stringify(file);
    if (index >= maxCheckpointFiles) return `unchecked ${label} (200-file limit)`;
    const previous = saved && Object.hasOwn(saved, file) ? saved[file] : null;
    if (typeof previous?.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(previous.sha256)) {
      return `unchecked ${label} (no saved fingerprint)`;
    }
    const path = resolve(cwd, file);
    const current = fileFingerprint(cwd, path);
    if (current === 'missing' && missingInsideWorkspace(cwd, path)) return `missing ${label}`;
    if (typeof current === 'string') {
      const reason = current === 'missing' ? 'unresolved path' : current;
      return `unchecked ${label} (${reason})`;
    }
    return `${current.sha256 === previous.sha256 ? 'unchanged' : 'changed'} ${label}`;
  });
}

export function snapshot(cwd, files = []) {
  // macOS /var and user-selected symlink paths may alias the real workspace.
  // Compare canonical roots so an in-project file is not rejected as outside.
  cwd = realpathSync(cwd);
  const result = { at: new Date().toISOString(), git: null, files: {} };
  const git = spawnSync('git', ['status', '--porcelain=v1', '--untracked-files=normal'], { cwd, encoding: 'utf8', windowsHide: true, timeout: 10000, maxBuffer: 1024 * 1024 });
  result.git = git.status === 0 ? git.stdout : 'unavailable (not a Git worktree or git failed)';
  const head = spawnSync('git', ['rev-parse', 'HEAD'], { cwd, encoding: 'utf8', windowsHide: true, timeout: 10000 });
  result.head = head.status === 0 ? head.stdout.trim() : null;
  for (const file of files.slice(0, maxCheckpointFiles)) {
    result.files[file] = fileFingerprint(cwd, resolve(cwd, file));
  }
  return result;
}
export function parseCheckpoints(text) {
  const found = [];
  for (const match of text.matchAll(/<soft-landing-checkpoint>\s*([\s\S]*?)\s*<\/soft-landing-checkpoint>/g)) {
    const value = JSON.parse(match[1]);
    for (const key of ['goal', 'nextStep']) if (typeof value[key] !== 'string' || !value[key].trim()) throw new Error(`Checkpoint missing ${key}`);
    for (const key of ['completed', 'files', 'tests', 'open', 'uncertain']) if (!Array.isArray(value[key]) || value[key].some(x => typeof x !== 'string')) throw new Error(`Checkpoint requires string array ${key}`);
    found.push(value);
  }
  return found;
}
export class RunStore {
  constructor(cwd, id = randomUUID()) {
    if (!/^[a-zA-Z0-9-]+$/.test(id)) throw new Error('Invalid run ID');
    this.dir = join(cwd, '.soft-landing', 'runs', id);
    this.id = id;
  }
  load() {
    try { return JSON.parse(readFileSync(join(this.dir, 'state.json'), 'utf8')); }
    catch (error) {
      if (error.code !== 'ENOENT') throw error;
      throw new Error(`No saved state for run ${this.id}. Use status without --run in this workspace to list saved tasks.`);
    }
  }
  save(state) { atomicJson(join(this.dir, 'state.json'), state); }
  event(type, data) {
    mkdirSync(this.dir, { recursive: true });
    const file = join(this.dir, 'events.jsonl');
    const fd = openSync(file, 'a');
    try { appendFileSync(fd, JSON.stringify({ at: new Date().toISOString(), type, data }) + '\n'); fsyncSync(fd); } finally { closeSync(fd); }
  }
  checkpoint(value, state) {
    const record = { at: new Date().toISOString(), ...value, actualState: snapshot(state.cwd, value.files) };
    const name = `checkpoint-${Date.now()}-${randomUUID().slice(0, 8)}.json`;
    atomicJson(join(this.dir, name), record);
    state.checkpoint = record;
    state.checkpointFile = name;
    this.save(state);
    return record;
  }
}
