import {
  mkdirSync, readdirSync, writeFileSync, readFileSync, renameSync, linkSync, copyFileSync, openSync, closeSync,
  fsyncSync, appendFileSync, fstatSync, readSync, unlinkSync, rmSync, statSync, lstatSync, realpathSync, constants,
} from 'node:fs';
import { resolve, relative, isAbsolute, join, dirname, sep } from 'node:path';
import { isUtf8 } from 'node:buffer';
import { randomUUID, createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { reviewOutcomes, readLegacyState } from './recovery.js';
import { formatSavedNotes } from './text.js';
import { bindProject, checkedFolder, parseStoredJson } from './inputs.js';

export const portablePrefix = 'portable-';

// A workspace itself may be an alias. Controller-owned paths below it must
// stay local, including when a link appears after the initial load.
function directory(path) {
  const info = lstatSync(path, { throwIfNoEntry: false });
  if (info && !info.isDirectory()) throw new Error(`Expected a local directory at ${path}`);
  return path;
}
function storageRoot(cwd) { return directory(join(cwd, '.soft-landing')); }
export function runsRoot(cwd) { return directory(join(storageRoot(cwd), 'runs')); }

const readFlags = constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK;
function readJson(file, maxBytes = Infinity) {
  const info = lstatSync(file);
  if (!info.isFile()) throw new Error(`Expected a regular file at ${file}`);
  if (info.size > maxBytes) throw new Error('Unusually large portable save. Check the original notes before continuing.');
  // Lossy decoding can turn an existing path into an apparently missing file.
  const bytes = readFileSync(file, { flag: readFlags });
  if (!isUtf8(bytes)) throw new SyntaxError('Invalid UTF-8 in saved JSON.');
  return parseStoredJson(bytes.toString());
}

function publishExclusive(temp, file) {
  // Link a complete record in one step where possible. Removable volumes
  // without hard links still need exclusive creation, never replacement.
  try { linkSync(temp, file); }
  catch (error) {
    if (!['ENOTSUP', 'ENOSYS', 'EPERM', 'EINVAL'].includes(error.code)) throw error;
    copyFileSync(temp, file, constants.COPYFILE_EXCL);
  }
}

// A Windows reader can briefly block a rename or unlink. Wait up to 310 ms.
function retrySharingConflict(operation) {
  for (let delay = 10; ; delay *= 2) {
    try { return operation(); }
    catch (error) {
      if (delay > 160 || !['EPERM', 'EACCES', 'EBUSY'].includes(error.code)) throw error;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, delay);
    }
  }
}
function atomicWrite(file, text, { exclusive = false, parent } = {}) {
  // A staged save owns an existing directory. Never recreate it if a
  // cleanup or a checkout switch removes it between files.
  if (parent) checkedFolder(parent);
  else mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  const temp = `${file}.${randomUUID()}.tmp`;
  const fd = openSync(temp, 'wx', 0o600);
  let renamed = false;
  try {
    try {
      if (parent) checkedFolder(parent);
      writeFileSync(fd, text);
      fsyncSync(fd);
    } finally { closeSync(fd); }
    if (exclusive) {
      if (parent) checkedFolder(parent);
      publishExclusive(temp, file);
    } else {
      retrySharingConflict(() => {
        if (parent) checkedFolder(parent);
        renameSync(temp, file);
      });
      renamed = true;
    }
  } finally {
    if (!renamed) retrySharingConflict(() => {
      if (!parent || parent.unchanged()) unlinkSync(temp);
    });
  }
}
const jsonText = value => JSON.stringify(value, null, 2) + '\n';
export function atomicJson(file, value, exclusive = false) {
  atomicWrite(file, jsonText(value), { exclusive });
}
export function alive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); return true; } catch (e) { return e.code !== 'ESRCH'; }
}
function readLock(file) {
  let lock;
  try { lock = readJson(file); }
  catch (error) { if (!(error instanceof SyntaxError)) throw error; }
  if (!lock || !Object.hasOwn(lock, 'pid') || [lock.pid, lock.childPid].some(pid => pid != null && (!Number.isInteger(pid) || pid <= 0))) {
    throw new Error('Cannot verify controller.lock. Check that the controller and app-server stopped before removing the damaged lock manually.');
  }
  return lock;
}

// First saves from separate MCP clients can race to seed the same rule.
// Preserve existing rules, including a one-byte '*' from a partial copy.
function ensurePrivateRules(root, label = '.soft-landing', parent) {
  const rules = join(root, '.gitignore');
  const seed = '*\n';
  let info = lstatSync(rules, { throwIfNoEntry: false });
  if (!info) {
    try { return atomicWrite(rules, seed, { exclusive: true, parent }); }
    catch (error) { if (error.code !== 'EEXIST') throw error; }
    info = lstatSync(rules);
  }
  if (!info.isFile() || info.size === 0 ||
      (info.size <= seed.length && readFileSync(rules, { flag: readFlags }).includes(0))) {
    throw new Error(`Check ${label}/.gitignore. It may be incomplete. Use a regular file with * on its own line to exclude new run records from routine Git adds.`);
  }
}

export function acquireLock(cwd) {
  const root = storageRoot(cwd);
  const file = join(root, 'controller.lock');
  const owner = { pid: process.pid, token: randomUUID() };
  try { atomicJson(file, { ...owner, childPid: null }, true); } catch (e) {
    if (e.code === 'EEXIST') throw new Error('Workspace locked. Inspect status; use unlock only after the previous controller and its app-server have stopped.');
    throw e;
  }
  let location;
  const owned = () => {
    if (location && !location.unchanged()) return false;
    try {
      const current = readLock(join(storageRoot(cwd), 'controller.lock'));
      return current.token === owner.token && current.pid === owner.pid;
    } catch (error) { if (error.code === 'ENOENT') return false; throw error; }
  };
  // Another controller may own the path by the time a retry runs.
  const release = () => retrySharingConflict(() => { if (owned()) unlinkSync(file); });
  try { location = bindProject(root); ensurePrivateRules(root); }
  catch (error) { release(); throw error; }
  function assertOwned(project) {
    if (project !== cwd || !owned()) {
      throw new Error('Workspace lock ownership changed. Stop and check the original .soft-landing folder before resuming.');
    }
  }
  return {
    assertOwned,
    update(childPid) {
      assertOwned(cwd);
      atomicJson(file, { ...owner, childPid });
    },
    release,
  };
}
export function unlock(cwd) {
  const file = join(storageRoot(cwd), 'controller.lock');
  const lock = readLock(file);
  retrySharingConflict(() => {
    if (alive(lock.pid) || alive(lock.childPid)) throw new Error('Controller or app-server PID is still alive; unlock refused.');
    const current = readLock(join(storageRoot(cwd), 'controller.lock'));
    if (current.token !== lock.token || current.pid !== lock.pid || current.childPid !== lock.childPid) {
      throw new Error('Workspace lock ownership changed.');
    }
    unlinkSync(file);
  });
}
const maxCheckpointFiles = 200;
const maxCheckpointFileBytes = 5 * 1024 * 1024;
const maxGitStatusBytes = 16 * 1024;
// Older snapshots used "missing" for any ENOENT, including dangling links.
export const verifiedAbsence = 'absent inside workspace';

function outsideWorkspace(cwd, path) {
  const rel = relative(cwd, path);
  return rel === '..' || rel.startsWith('..' + sep) || isAbsolute(rel);
}

// Both inputs must already be canonical. path.relative folds case even
// on Windows volumes with case-sensitive directories.
function withinProject(cwd, resolved) {
  return cwd === resolved || resolved.startsWith(cwd.endsWith(sep) ? cwd : cwd + sep);
}

function checkpointPath(cwd, file) {
  // POSIX resolves links before '..', including inside a link's own target.
  // Preserve the original spelling until the native filesystem lookup.
  if (process.platform === 'win32') return resolve(cwd, file);
  return isAbsolute(file) ? file : cwd + sep + file;
}

function targetHash(cwd, path) {
  return createHash('sha256').update(relative(cwd, path).split(sep).join('/')).digest('hex');
}

// A lossy POSIX link target can name another file containing a literal U+FFFD.
// Reject it before reading the file or recording an absent destination.
function fingerprintPath(path) {
  const bytes = realpathSync.native(path, { encoding: 'buffer' });
  if (!isUtf8(bytes)) throw new Error('Invalid UTF-8 in resolved path.');
  return bytes.toString();
}

function fileFingerprint(cwd, path, wasAbsent = false) {
  if (outsideWorkspace(cwd, path)) return 'outside workspace; inspect manually';
  let actualPath;
  try {
    actualPath = fingerprintPath(path);
    if (!withinProject(cwd, actualPath)) return 'symlink outside workspace; inspect manually';
    // A replacement directory may lead outside and then link back inside.
    if (wasAbsent && workspaceEntry(cwd, path) !== 'present') return 'unresolved path';
    // macOS realpath can drop an invalid trailing slash on a regular file.
    const before = statSync(path, { bigint: true });
    if (!before.isFile() || before.size > maxCheckpointFileBytes) return 'directory or >5 MB; inspect manually';
    const file = readFileSync(actualPath, { flag: readFlags });
    if (file.length > maxCheckpointFileBytes) return 'directory or >5 MB; inspect manually';
    const after = statSync(path, { bigint: true });
    if (before.dev !== after.dev || before.ino !== after.ino || before.ctimeNs !== after.ctimeNs ||
        before.mtimeNs !== after.mtimeNs || BigInt(file.length) !== after.size || fingerprintPath(path) !== actualPath) {
      return 'changed during inspection';
    }
    // A symlink can point to an identical copy or a script can lose its
    // execute bit. Store no absolute paths or unlisted link destinations.
    return {
      sha256: createHash('sha256').update(file).digest('hex'), bytes: file.length,
      targetHash: targetHash(cwd, actualPath),
      ...(process.platform !== 'win32' && { executeBits: Number(after.mode & 0o111n) }),
    };
  } catch (error) {
    // Disappearance after a successful lookup is an inconclusive observation.
    if (error.code !== 'ENOENT' || actualPath) return 'unreadable';
    const entry = workspaceEntry(cwd, path);
    return entry?.absent ? entry : 'unresolved path';
  }
}

// Find the first absent entry without following a dangling link. Resolve each
// existing link before handling "..", as in the original filesystem lookup.
function workspaceEntry(cwd, path) {
  const root = cwd.endsWith(sep) ? cwd : cwd + sep;
  if (!path.startsWith(root)) return;
  const parts = path.slice(root.length).split(sep);
  if (!parts.at(-1) || parts.at(-1) === '.') return;
  let parent = cwd;
  try {
    for (const [i, part] of parts.entries()) {
      if (!part || part === '.') continue;
      parent = join(parent, part);
      if (part === '..' && outsideWorkspace(cwd, parent)) return;
      let entry = lstatSync(parent, { throwIfNoEntry: false });
      // Creating a missing folder in "folder/../old" can reveal an existing file.
      if (!entry) {
        if (parts.includes('..', i)) return;
        // A branch switch can point "current/receipt" at an older release.
        // Include the missing suffix so creating ordinary directories is safe.
        const folder = fingerprintPath(dirname(parent));
        // The parent could have been replaced between lstat and realpath.
        // Confirm absence under the same resolved parent we will fingerprint.
        if (!withinProject(cwd, folder) || lstatSync(join(folder, part), { throwIfNoEntry: false }) ||
            fingerprintPath(dirname(parent)) !== folder) return;
        const target = join(folder, parts.slice(i).join(sep));
        return { absent: true, targetHash: targetHash(cwd, target) };
      }
      if (entry.isSymbolicLink()) {
        parent = fingerprintPath(parent);
        if (!withinProject(cwd, parent)) return;
        entry = statSync(parent);
      }
      if (i === parts.length - 1) return 'present';
      if (!entry.isDirectory()) return;
    }
  } catch { /* An unresolved entry is neither a verified absence nor a safe creation. */ }
}

// Old saves only recorded contents. Compare extra fields when both
// snapshots support them, including after a move between platforms.
function metadataChange(before, after) {
  const changes = [];
  if (before.targetHash !== undefined && before.targetHash !== after.targetHash) changes.push('resolved path changed');
  if (before.executeBits !== undefined && after.executeBits !== undefined && before.executeBits !== after.executeBits) {
    changes.push('execute permissions changed');
  }
  if (changes.length && before.sha256 !== after.sha256) changes.unshift('contents changed');
  return changes.join(', ');
}

const isDigest = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);

/** @returns {{ file: string, status: string, reason?: string, sha256?: string }[] | null} */
export function inspectCheckpointFiles(cwd, checkpoint) {
  if (!Array.isArray(checkpoint?.files)) return null;
  cwd = realpathSync.native(cwd);
  const saved = checkpoint.actualState?.files;
  return checkpoint.files.map((file, index) => {
    const unchecked = reason => ({ file, status: 'unchecked', reason });
    if (index >= maxCheckpointFiles) return unchecked('200-file limit');
    const previous = saved && !Array.isArray(saved) && Object.hasOwn(saved, file) ? saved[file] : null;
    const wasAbsent = previous === verifiedAbsence || previous?.absent === true;
    if (!wasAbsent && !isDigest(previous?.sha256)) return unchecked('no saved fingerprint');
    const { targetHash: destination, executeBits } = previous;
    if ((destination !== undefined || previous.absent) && !isDigest(destination) ||
        previous.absent && (previous.sha256 !== undefined || executeBits !== undefined) ||
        executeBits !== undefined && (!Number.isInteger(executeBits) || (executeBits & 0o111) !== executeBits)) {
      return unchecked('invalid saved metadata');
    }
    const path = checkpointPath(cwd, file);
    const current = fileFingerprint(cwd, path, wasAbsent);
    if (typeof current === 'string') return unchecked(current);
    if (previous === verifiedAbsence && targetHash(cwd, path) !== current.targetHash) {
      return unchecked('no saved link destination');
    }
    if ((wasAbsent || current.absent) && destination !== undefined && destination !== current.targetHash) {
      return unchecked('resolved path changed');
    }
    if (current.absent) return { file, status: wasAbsent ? 'absent' : 'missing' };
    // Two different edits can have the same status. Confirm the exact contents.
    if (wasAbsent) return { file, status: 'created', ...current };
    const reason = metadataChange(previous, current);
    const status = reason || previous.sha256 !== current.sha256 ? 'changed' : 'unchanged';
    return { file, status, ...current, ...(reason && { reason }) };
  });
}

export function compareCheckpointFiles(cwd, checkpoint) {
  const files = inspectCheckpointFiles(cwd, checkpoint);
  return files && files.map(({ file, status, reason }) =>
    `${status} ${JSON.stringify(file)}${reason ? ` (${reason})` : ''}`);
}

function gitSnapshot(cwd) {
  // Synchronous Git probes delay quota checks and pause requests. Share
  // one deadline and stop a stuck Git process even if it ignores SIGTERM.
  const options = { cwd, windowsHide: true, timeout: 1500, killSignal: 'SIGKILL' };
  const deadline = performance.now() + options.timeout;
  // Both the previous and current observations travel in the resume prompt.
  const probe = spawnSync('git', [
    '--no-optional-locks', 'status', '--porcelain=v1', '--untracked-files=normal', '--', '.', ':(exclude).soft-landing/',
  ], { ...options, maxBuffer: maxGitStatusBytes });
  if (probe.error?.code === 'ETIMEDOUT') {
    return { git: '[Git status timed out. Inspect status and HEAD before continuing.]', head: null };
  }
  let git;
  if (probe.error?.code === 'ENOBUFS') {
    const text = probe.stdout?.subarray(0, maxGitStatusBytes).toString() || '';
    git = text.slice(0, text.lastIndexOf('\n') + 1) + '[Git status truncated. Inspect the full git status before continuing.]';
  } else if (probe.status === 0 && !probe.error) {
    git = probe.stdout.toString();
    // Git can exit successfully after skipping unreadable directories.
    if (probe.stderr?.length) git += '[Git status may be incomplete. Check Git warnings before continuing.]';
  } else git = 'unavailable (not a Git worktree or git failed)';
  const timeout = Math.floor(deadline - performance.now());
  // Two branches can point to the same commit with a clean worktree.
  // Ask the existing probe for the local ref, without collecting upstreams.
  const head = timeout > 0 && spawnSync('git', ['rev-parse', 'HEAD', '--symbolic-full-name', 'HEAD'],
    { ...options, timeout, encoding: 'latin1', maxBuffer: 8192 });
  if (!head || head.error?.code === 'ETIMEDOUT') {
    if (git && !git.endsWith('\n')) git += '\n';
    return { git: git + '[Git snapshot timed out. Inspect HEAD before continuing.]', head: null };
  }
  if (head.error || head.status !== 0) return { git, head: null };
  const [oid, ref] = head.stdout.split(/\r?\n/);
  if (!/^[0-9a-f]+$/.test(oid) || (ref && ref !== 'HEAD' && !ref.startsWith('refs/heads/'))) {
    return { git, head: null };
  }
  // Ref names are byte strings. Keep a fingerprint and avoid guessing on
  // warnings such as an ambiguous HEAD.
  const result = { git, head: oid };
  if (ref && !head.stderr?.length) {
    result.branchId = ref === 'HEAD' ? 'detached' : createHash('sha256').update(ref, 'latin1').digest('hex');
  }
  return result;
}

export function snapshot(cwd, files = [], { includeGit = true } = {}) {
  // macOS /var and user-selected symlink paths may alias the real workspace.
  // Compare canonical roots so an in-project file is not rejected as outside.
  cwd = realpathSync.native(cwd);
  const result = { at: new Date().toISOString(), ...(includeGit && gitSnapshot(cwd)) };
  result.files = Object.fromEntries(files.slice(0, maxCheckpointFiles).map(file =>
    [file, fileFingerprint(cwd, checkpointPath(cwd, file))]));
  return result;
}

function portableReceipt({ id, checkpoint }) {
  // Classify the saved observation. A receipt can appear before we reply.
  const absent = [], unchecked = [];
  let fingerprintedCount = 0;
  for (const file of checkpoint.files) {
    const saved = checkpoint.actualState.files[file];
    if (saved?.absent) absent.push(file);
    else if (saved?.sha256) fingerprintedCount++;
    else unchecked.push(file);
  }
  return { id, at: checkpoint.at, fingerprintedCount, absent, unchecked };
}

// Only the selected project can be an alias. Bind each child before
// using it, without recreating a missing parent or following a link.
function bindSaveDirectory(path, { fresh = false } = {}) {
  try { mkdirSync(path, { mode: 0o700 }); }
  catch (error) { if (fresh || error.code !== 'EEXIST') throw error; }
  const folder = bindProject(directory(path));
  // A case-insensitive volume may return a different spelling of the
  // name. Require a real directory immediately below the bound parent.
  if (dirname(checkedFolder(folder)) !== dirname(path) || !lstatSync(path).isDirectory() ||
      (fresh && readdirSync(path).length)) {
    throw new Error('Save folder changed. Check the original .soft-landing folder.');
  }
  return folder;
}

export class ControllerLockError extends Error {}

// A portable save owns a new directory and never updates a managed run.
// Keep it out of the run list until one rename publishes the complete record.
// A terminated MCP process therefore cannot strand a controller lock.
export function savePortable(project, notes) {
  const { cwd } = project;
  const checkIdle = () => {
    const root = storageRoot(checkedFolder(project));
    if (lstatSync(join(root, 'controller.lock'), { throwIfNoEntry: false })) throw new ControllerLockError('Workspace locked.');
    return root;
  };
  const root = checkIdle();
  const storage = bindSaveDirectory(root);
  ensurePrivateRules(checkedFolder(storage), '.soft-landing', storage);
  const runs = bindSaveDirectory(join(checkedFolder(storage), 'runs'));
  const checkDestination = () => {
    checkIdle();
    checkedFolder(storage);
    checkedFolder(runs);
  };
  const id = portablePrefix + randomUUID();
  const checkpoint = {
    ...notes, source: 'portable', at: new Date().toISOString(),
    actualState: snapshot(cwd, notes.files, { includeGit: false }),
    observedUntil: new Date().toISOString(),
  };
  const state = { id, cwd, kind: 'portable', status: 'saved', goal: notes.goal, checkpoint };
  const receipt = portableReceipt(state);
  const text = formatSavedNotes(checkpoint, receipt);
  // Fingerprinting can outlast the checkout itself. Check its identity
  // before making any more directories or writing the user's notes.
  checkDestination();
  const pending = join(storage.cwd, '.' + id + '.tmp');
  const staged = bindSaveDirectory(pending, { fresh: true });
  const write = (name, body) => {
    // Creating the staging folder can race with a change of its parent.
    checkDestination();
    atomicWrite(join(pending, name), body, { parent: staged });
  };
  try {
    // Custom parent rules may allow JSON files. Protect even an interrupted save.
    write('.gitignore', '*\n');
    write('state.json', jsonText(state));
    try { write('notes.txt', text); }
    catch (error) {
      // Preserve the original save if the optional copy runs out of space.
      if (error.code !== 'ENOSPC' && error.code !== 'EDQUOT') throw error;
      receipt.notesUnavailable = true;
    }
    retrySharingConflict(() => {
      checkDestination();
      renameSync(checkedFolder(staged), join(runs.cwd, id));
    });
  } catch (error) {
    if (staged.unchanged()) rmSync(pending, { recursive: true, force: true });
    throw error;
  }
  return { ...state, receipt };
}

function checkJournal(info) {
  if (info && (!info.isFile() || info.nlink > 1)) throw new Error('Expected a local, unlinked events.jsonl file.');
}

function withJournal(dir, flags, use) {
  const file = join(dir, 'events.jsonl');
  checkJournal(lstatSync(file, { throwIfNoEntry: false }));
  const fd = openSync(file, flags | constants.O_NOFOLLOW | constants.O_NONBLOCK, 0o600);
  try {
    const info = fstatSync(fd);
    checkJournal(info);
    return use(fd, info.size);
  } finally { closeSync(fd); }
}

// Beta 1 could clear a failed turn's status before a quota hold. Inspect
// only a bounded tail, without following a link or modifying the journal.
function latestTurnEvent(dir) {
  try {
    return withJournal(dir, constants.O_RDONLY, (fd, size) => {
      const tail = Buffer.alloc(Math.min(size, 64 * 1024));
      const start = size - tail.length;
      if (readSync(fd, tail, 0, tail.length, start) !== tail.length) return;
      const lines = tail.toString().split('\n');
      for (let i = lines.length - 1; i >= (start ? 1 : 0); i--) {
        if (!lines[i]) continue;
        const event = JSON.parse(lines[i]);
        if (event.type === 'turn/completed' || event.type === 'turn-start-requested') return event;
      }
    });
  } catch { /* Missing or torn evidence stays unverified until resume. */ }
}

export function validRunId(id) {
  return typeof id === 'string' && /^[a-zA-Z0-9-]+$/.test(id);
}

export const manualCopyHint = 'In the original project, check .soft-landing/runs/<ID>/notes.txt manually. ' +
  'Treat it as unverified history.';

export class UnverifiedCopyError extends Error {}

export class RunStore {
  #location;
  #lock;
  constructor(cwd, id = randomUUID()) {
    if (!validRunId(id)) throw new Error('Invalid run ID');
    this.cwd = cwd;
    this.id = id;
  }
  get dir() { return directory(join(runsRoot(this.cwd), this.id)); }
  // Bind existing runs before the first asynchronous setup step. Offline
  // readers need neither a lock nor a writable directory.
  guard(lock) {
    lock.assertOwned(this.cwd);
    this.#lock = lock;
    const dir = this.dir;
    if (lstatSync(dir, { throwIfNoEntry: false })) this.#location ??= bindProject(dir);
    return this;
  }
  // Cleanup of ignored files can remove a whole active run. Never recreate
  // it on the next save, including a retry after the first write failed.
  #writeDir() {
    this.#lock?.assertOwned(this.cwd);
    const dir = this.dir;
    if (this.#location && !this.#location.unchanged()) {
      throw new Error('The active run folder changed or is unavailable. Check the original task before resuming.');
    }
    ensurePrivateRules(dir, '.soft-landing/runs/' + this.id);
    this.#location ??= bindProject(dir);
    return dir;
  }
  load() {
    const dir = this.dir;
    const portableId = this.id.startsWith(portablePrefix);
    const recovery = portableId
      ? 'Check the original chat and current files before relying on an earlier save.'
      : `Inspect checkpoint-*.json and events.jsonl in ${dir} before continuing.`;
    let state;
    // Searching for a later save should not read a huge damaged neighbor.
    // Portable notes are capped at 32 KiB plus paths and file fingerprints.
    try { state = readJson(join(dir, 'state.json'), portableId ? 512 * 1024 : Infinity); }
    catch (error) {
      const invalid = error instanceof SyntaxError;
      if (!invalid && error.code !== 'ENOENT') throw error;
      const reason = invalid ? `Invalid JSON in state.json for run ${this.id}.` : `No saved state for run ${this.id}.`;
      const help = invalid || lstatSync(dir, { throwIfNoEntry: false }) ? recovery : 'Use status --list in this workspace to list saved tasks.';
      const message = reason + ' ' + help;
      if (portableId) {
        // A missing or torn record cannot establish ownership. Never open the copy.
        let copy;
        try { copy = lstatSync(join(this.dir, 'notes.txt')); }
        catch { /* Keep the original diagnosis if the copy cannot be checked. */ }
        if (copy?.isFile() && copy.nlink === 1 && copy.size > 0) {
          throw new UnverifiedCopyError(message);
        }
      }
      throw new Error(message);
    }
    if (state?.id !== this.id) throw new Error(`Saved task does not match run ${this.id}. ${recovery}`);
    const portable = state.kind === 'portable';
    if (portable !== portableId ||
        (portable && (state.status !== 'saved' || state.threadId != null || state.config != null ||
          state.checkpoint?.source !== 'portable' || !Array.isArray(state.checkpoint.files)))) {
      throw new Error(`Invalid portable save for run ${this.id}. ${recovery}`);
    }
    const record = value => value !== null && typeof value === 'object' && !Array.isArray(value);
    const invalidText = ['createdAt', 'goal', 'status', 'error', 'threadId', 'turnId', 'lastTurnId', 'startAfterTurnId',
      'priorGuidance', 'pendingResumePrompt', 'unconfirmedResumePrompt']
      .some(key => state[key] != null && typeof state[key] !== 'string');
    const invalidWarnings = ['warnings', 'pendingWarnings'].some(key => state[key] != null && (!Array.isArray(state[key]) || !state[key].every(record)));
    const invalidTools = state.tools != null && (!record(state.tools) || !Object.values(state.tools).every(record));
    const invalidTurnId = id => id !== null && (typeof id !== 'string' || !id.trim());
    const invalidIds = ids => ids !== undefined && (!Array.isArray(ids) || ids.some(id => id === null || invalidTurnId(id)));
    const invalidHistory = (state.incompleteTurnIds != null && (!Array.isArray(state.incompleteTurnIds) ||
      state.incompleteTurnIds.some(invalidTurnId))) ||
      invalidIds(state.laterTurnIds) || invalidIds(state.preStartTurnIds) ||
      (state.priorOutcome !== undefined && !reviewOutcomes.includes(state.priorOutcome)) ||
      (state.pendingHistoryTurnId !== undefined && invalidTurnId(state.pendingHistoryTurnId)) ||
      (state.pendingHistoryGap !== undefined && typeof state.pendingHistoryGap !== 'boolean');
    const files = state.checkpoint?.files;
    const invalidCheckpoint = (state.checkpoint != null && !record(state.checkpoint)) ||
      (files != null && (!Array.isArray(files) || files.some(file => typeof file !== 'string')));
    if (invalidText || invalidWarnings || invalidTools || invalidHistory || invalidCheckpoint) {
      throw new Error(`Invalid saved state for run ${this.id}. ${recovery}`);
    }
    return readLegacyState(state, () => latestTurnEvent(dir));
  }
  save(state) {
    if (state.id !== undefined && state.id !== this.id) throw new Error(`Saved task does not match run ${this.id}.`);
    atomicJson(join(this.#writeDir(), 'state.json'), { ...state, id: this.id });
  }
  event(type, data) {
    const dir = this.#writeDir();
    withJournal(dir, constants.O_RDWR | constants.O_APPEND | constants.O_CREAT, (fd, size) => {
      const at = new Date().toISOString();
      let prefix = '';
      // A crash or full disk may have cut a record short. Preserve its bytes
      // and isolate it from the next event without scanning the journal.
      if (size) {
        const last = Buffer.alloc(1);
        if (readSync(fd, last, 0, 1, size - 1) !== 1) throw new Error('Cannot verify the end of events.jsonl.');
        if (last[0] !== 0x0a) {
          const message = 'The previous journal entry may be incomplete. Verify its outcome before continuing.';
          prefix = '\n' + JSON.stringify({ at, type: 'journal-recovery', data: { previousBytes: size, message } }) + '\n';
        }
      }
      appendFileSync(fd, prefix + JSON.stringify({ at, type, data }) + '\n');
      fsyncSync(fd);
    });
  }
  checkpoint(value, state, options) {
    const record = { ...value, at: new Date().toISOString(), actualState: snapshot(state.cwd, value.files, options) };
    const name = `checkpoint-${Date.now()}-${randomUUID().slice(0, 8)}.json`;
    atomicJson(join(this.#writeDir(), name), record);
    const update = { checkpoint: record, checkpointFile: name };
    this.save({ ...state, ...update });
    Object.assign(state, update);
    return record;
  }
}
