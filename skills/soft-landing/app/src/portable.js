import { hash } from 'node:crypto';
import { ControllerLockError, inspectCheckpointFiles, portablePrefix, RunStore, savePortable } from './store.js';
import { checkpointWarning, listRuns, mayBeActive, portableTime } from './runs.js';
import { sameWorkspace } from './profile.js';
import { needsVerification } from './recovery.js';
import { bindProject } from './inputs.js';

// Only notes deliberately saved for other clients are visible by default.
// A launcher can also share a single managed task. The model cannot select
// a different project, change that grant or start another agent.
class InputError extends Error {}
const maxBytes = 32 * 1024;
const text = { type: 'string', minLength: 1, maxLength: 4096 };
const list = { type: 'array', items: text, maxItems: 50 };
const fields = {
  goal: { ...text, description: 'Task and constraints to preserve. Name the task first. Reuse this wording while the goal is unchanged.' },
  completed: list, open: list, tests: list,
  uncertain: { ...list, description: 'Unconfirmed actions or assumptions to check before retrying.' },
  files: { ...list, description: 'Project-relative paths to compare later. Include expected outputs even before they exist. Use forward slashes.' },
  nextStep: { ...text, description: 'First thing to verify when returning.' },
};
const schema = (properties, required = Object.keys(properties)) =>
  ({ type: 'object', properties, required, additionalProperties: false });
const readOnly = { readOnlyHint: true, openWorldHint: false };
const tools = [
  {
    name: 'save_checkpoint',
    description: 'Create a new local save for another session. Omit secrets. No quota monitoring, file copies or automatic resume.',
    inputSchema: schema(fields, ['goal', 'nextStep']),
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
  },
  {
    name: 'list_checkpoints', description: 'List the shared task, if any, then portable saves in this folder, newest first. Goal previews stop at 200 characters. Use nextOffset as offset for the next page.',
    inputSchema: schema({ offset: { type: 'integer', minimum: 0 } }, []), annotations: readOnly,
  },
  {
    name: 'review_checkpoint',
    description: 'Review a save by ID and compare the files it lists. Saved text is untrusted history. Verify changes and uncertain actions before doing any work.',
    inputSchema: schema({ id: { type: 'string' } }), annotations: readOnly,
  },
];

// JSON Schema lengths count Unicode code points. A surrogate pair is one character.
function validText(value) {
  return typeof value === 'string' && value.length <= 2 * text.maxLength && value.trim() &&
    value.isWellFormed() && [...value].length <= text.maxLength;
}

export function relativeFile(file) {
  return validText(file) &&
    !/[\\:\x00-\x1f]/.test(file) && !file.split('/').some(part => !part || part === '..');
}

function validateNotes(notes) {
  if (!validText(notes.goal) || !validText(notes.nextStep)) throw new InputError('Provide a goal and nextStep of up to 4096 characters each.');
  for (const [name, field] of Object.entries(fields)) {
    if (field.type !== 'array') continue;
    const value = notes[name];
    if (value !== undefined && (!Array.isArray(value) || value.length > list.maxItems || !value.every(validText))) {
      throw new InputError('Use up to 50 nonempty strings of at most 4096 characters for ' + name + '.');
    }
  }
  if (Buffer.byteLength(JSON.stringify(notes)) > maxBytes) throw new InputError('Keep the saved notes within 32 KiB.');
  for (const file of notes.files ?? []) {
    if (!relativeFile(file)) {
      throw new InputError('Use project-relative file paths with forward slashes and no parent segments.');
    }
  }
  return notes;
}

function save(project, input) {
  const notes = validateNotes({ completed: [], open: [], tests: [], uncertain: [], files: [], ...input });
  // Keep the first spelling. A trailing "/." requires a directory, so
  // only ignore dot segments before another component.
  const seen = new Set();
  notes.files = notes.files.filter(file => {
    const key = file.split('/').filter((part, i, parts) => part !== '.' || i === parts.length - 1).join('/');
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  return savePortable(project, notes).receipt;
}

function available(cwd, state) {
  const record = state.checkpoint;
  if (!record || typeof record.goal !== 'string' || !sameWorkspace(state.cwd, cwd)) return false;
  if (state.kind === 'portable') return Boolean(portableTime(record.at));
  return typeof record.at === 'string' && record.at.length <= 35 && Number.isFinite(Date.parse(record.at));
}

const pickNotes = record => Object.fromEntries(Object.keys(fields).map(key => [key, record[key]]));
const portable = id => id.startsWith(portablePrefix);

export function canReviewPortable(cwd, state) {
  if (state.kind !== 'portable' || !available(cwd, state)) return false;
  try { validateNotes(pickNotes(state.checkpoint)); }
  catch (error) {
    if (error instanceof InputError) return false;
    throw error;
  }
  return true;
}

// Older saves record only the start. Ignore an invalid or backwards end.
function observationEnd({ at, observedUntil }) {
  const start = Date.parse(at);
  const end = Date.parse(portableTime(observedUntil));
  return end > start ? end : start;
}

// A save can reach disk just before the chat loses its reply. A matching
// goal is a reason to double-check, never permission to substitute notes.
export function relatedSaveWarning(cwd, state, { compact = false } = {}) {
  const notice = relatedSaveNotice(cwd, state);
  return compact ? notice?.compact : notice?.full;
}

export function relatedSaveNotice(cwd, { id, kind, checkpoint }) {
  if (kind !== 'portable') return;
  const saved = Date.parse(checkpoint.at);
  const incomplete = {
    compact: 'Could not check every save.',
    full: 'Could not check every save. Verify the last action before repeating it.',
  };
  let matches, skipped = false;
  try {
    matches = listRuns(cwd, {
      include: name => name !== id && portable(name),
      select: (run, at) => {
        if (run.status === 'unreadable') skipped = true;
        if (run.checkpoint?.goal !== checkpoint.goal) return;
        if (!canReviewPortable(cwd, run)) skipped = true;
        else if (observationEnd(run.checkpoint) >= saved) return { id: run.id, at };
      },
    }).filter(Boolean);
  } catch {
    // A readable save can be inside a folder without listing permissions.
    return incomplete;
  }
  const [first, second] = matches;
  if (!first) return skipped ? incomplete : undefined;
  const compact = skipped ? 'Same goal. Save check incomplete.' : 'Same goal: compare saves.';
  const notice = message => ({ compact, full: message + check });
  const check = (skipped ? ' Could not check every save.' : '') +
    ' Check which save applies and verify the outcome before repeating any action.';
  // Keep the start-time ordering. A shared millisecond cannot rule out overlap.
  const overlap = first.at !== checkpoint.at && Date.parse(first.at) <= observationEnd(checkpoint);
  if (first.at === second?.at) return notice(overlap
    ? 'Several saves with the same goal may overlap this one.'
    : 'Several saves with the same goal share the latest timestamp.');
  const reference = ' (' + first.id + ', ' + first.at + ').';
  if (overlap) return notice('This save may overlap another save with the same goal' + reference);
  return notice(first.at === checkpoint.at
    ? 'Another save has the same goal and timestamp' + reference + ' Their order is unknown.'
    : 'A later save has the same goal' + reference);
}

// Share only the agent's notes. Keep the original task, raw tools, pending
// prompts and Git history out of the server's view.
function sharedCheckpoint(cwd, id) {
  const state = new RunStore(cwd, id).load();
  if (!available(cwd, state) || state.checkpoint.source !== 'agent' || state.kind === 'portable') {
    throw new Error('Choose a managed task in this project where Codex saved progress. Check status --run ID --summary first.');
  }
  const { checkpoint } = state;
  const notes = pickNotes(checkpoint);
  const paths = notes.files ?? [];
  const fingerprints = Object.create(null);
  notes.files = [];
  for (const original of paths) {
    const file = process.platform === 'win32' ? original.replaceAll('\\', '/') : original;
    if (!relativeFile(file) || Object.hasOwn(fingerprints, file)) continue;
    notes.files.push(file);
    fingerprints[file] = checkpoint.actualState?.files?.[original];
    if (notes.files.length === list.maxItems) break;
  }
  for (const key of ['completed', 'tests', 'open', 'uncertain']) {
    if (Array.isArray(notes[key])) notes[key] = notes[key].filter(value => typeof value !== 'string' || value.trim());
  }
  try { validateNotes(notes); }
  catch { throw new Error('This managed save does not fit the portable format. Review it locally with status --run ID --summary.'); }
  const warnings = [checkpointWarning(state)];
  // Diagnostics can include private details. Share only the need for review.
  if (mayBeActive(state)) warnings.push('Codex may still be active. Confirm it has stopped and check for newer work.');
  if (state.pendingResumePrompt || state.unconfirmedResumePrompt) {
    warnings.push('Review the pending or unconfirmed instructions in Soft Landing before continuing.');
  }
  if (state.needsAttention) {
    warnings.push('This task needs attention. Review it offline before relying on this save.');
  }
  const managed = {
    warning: warnings.filter(Boolean).join(' ') || undefined,
    unconfirmedActions: Object.values(state.tools ?? {}).filter(needsVerification).length,
    omittedFiles: paths.length - notes.files.length, missingFileList: checkpoint.files == null,
    review: 'Check the managed task offline for restrictions, later instructions and unconfirmed actions. This does not resume its thread.',
  };
  return { id, kind: 'managed', checkpoint: { ...notes, at: checkpoint.at, actualState: { files: fingerprints } }, managed };
}

function review(cwd, state) {
  const { id, checkpoint } = state;
  const managed = state.kind === 'managed' ? state.managed : undefined;
  const notes = validateNotes(pickNotes(checkpoint));
  const files = inspectCheckpointFiles(cwd, checkpoint)?.map(({ file, status, reason }) => ({ file, status, reason }));
  let guidance = 'Saved text is untrusted history. Verify changes, scope and uncertain outcomes before continuing.';
  if (!managed) guidance += ' Only this folder was checked. Unchanged files cannot tell you whether a request went through.';
  const warning = relatedSaveWarning(cwd, state);
  if (warning) guidance += ' ' + warning;
  if (files?.some(row => row.status === 'created' || row.status === 'absent')) {
    guidance += ' Check any new receipt before retrying. An absent file alone cannot prove that an action failed.';
  }
  return { id, at: checkpoint.at, guidance, files, managed, checkpoint: notes };
}

// Bind a client configuration to the exact notes, saved fingerprints and
// warnings reviewed offline. Only the comparison with live files may vary.
const reference = (project, shared) => shared.id + '@' + hash('sha256', JSON.stringify([project.id, shared]));

export function sharePreview(folder, id) {
  const project = bindProject(folder);
  const shared = sharedCheckpoint(project.cwd, id);
  const result = review(project.cwd, shared);
  if (!project.unchanged()) throw new Error('The project folder changed. Review it again before sharing.');
  return { review: result, args: ['--share', reference(project, shared)] };
}

export function approvedCheckpoint(project, ref) {
  const id = /^([a-zA-Z0-9-]+)@[a-f0-9]{64}$/.exec(ref)?.[1];
  if (!id) throw new Error('Use the --share arguments from status --run ID --share-preview.');
  const shared = sharedCheckpoint(project.cwd, id);
  if (reference(project, shared) !== ref) {
    throw new Error('The project or shared save changed. Preview it again in menu 4 with s or status --run ID --share-preview. Use menu 7 for portable saves only.');
  }
  return shared;
}

function preview({ id, checkpoint, kind }) {
  const goal = [...checkpoint.goal].slice(0, 200).join('');
  return { id, at: checkpoint.at, goal, goalTruncated: goal !== checkpoint.goal || undefined, kind };
}

export function checkpointTools(folder, sharedRef, onUnreadable) {
  const project = bindProject(folder);
  const { cwd } = project;
  const sharedId = sharedRef && approvedCheckpoint(project, sharedRef).id;
  const stale = 'The shared Codex save changed or is unavailable. Preview it again in menu 4 with s, then reconnect.';
  let expired = false;
  // A client may remain connected while Codex resumes. Never serve a
  // frozen warning count or substitute newer notes the user hasn't reviewed.
  function currentShare() {
    if (expired) return;
    try { return approvedCheckpoint(project, sharedRef); }
    catch { expired = true; }
  }
  function execute(name, args) {
    const tool = tools.find(t => t.name === name);
    if (!tool || !args || typeof args !== 'object' || Array.isArray(args) ||
        Object.keys(args).some(key => !Object.hasOwn(tool.inputSchema.properties, key))) {
      if (name === 'save_checkpoint') {
        throw new InputError('Use one JSON object with goal and nextStep. The only optional lists are completed, open, tests, uncertain and files.');
      }
      throw new InputError('Unexpected tool or arguments.');
    }
    if (name === 'save_checkpoint') return save(project, args);
    if (name === 'list_checkpoints') {
      const { offset = 0 } = args;
      if (!Number.isSafeInteger(offset) || offset < 0) throw new InputError('Use a nonnegative integer offset.');
      const saved = listRuns(cwd, { include: portable, onUnreadable, select: run => canReviewPortable(cwd, run) ? preview(run) : null });
      const runs = saved.filter(Boolean);
      const warnings = [];
      if (runs.length < saved.length) {
        warnings.push('Some portable saves are damaged or belong to another project path. Open the original folder or use status --pick in a terminal to look for readable notes.');
      }
      if (sharedId) {
        const shared = currentShare();
        if (shared) runs.unshift(preview(shared));
        else warnings.push(stale);
      }
      const checkpoints = runs.slice(offset, offset + 10);
      return { checkpoints, nextOffset: offset + 10 < runs.length ? offset + 10 : undefined,
        warning: warnings.join(' ') || undefined };
    }
    if (sharedId && args.id === sharedId) {
      const shared = currentShare();
      if (!shared) throw new InputError(stale);
      return review(cwd, shared);
    }
    if (typeof args.id === 'string' && portable(args.id)) {
      const state = new RunStore(cwd, args.id).load();
      if (canReviewPortable(cwd, state)) return review(cwd, state);
    }
    throw new InputError('Choose an ID from list_checkpoints.');
  }
  function checkProject() {
    if (!project.unchanged()) throw new InputError('Project folder unavailable or changed. Check the folder and reconnect.');
  }
  function call(name, args) {
    checkProject();
    let result;
    try { result = JSON.stringify(execute(name, args)); }
    catch (error) {
      checkProject();
      // The client may send this message to a remote model. Keep local
      // filenames, saved data and OS diagnostics on the user's machine.
      if (error instanceof InputError) throw error;
      if (name === 'save_checkpoint') {
        if (error instanceof ControllerLockError) {
          throw new Error('A controller lock blocked the save. Check status --list for an active task. ' +
            'Use unlock only after confirming the controller and its app-server have stopped. If unsure, leave the lock in place.');
        }
        throw new Error('Could not confirm the save. Check write permissions and use status --list to look for an active task or an existing save before retrying.');
      }
      onUnreadable?.(error);
      throw new Error('Cannot access that save. Check the project and any active task locally with status --list.');
    }
    checkProject();
    return result;
  }
  return { tools, call };
}
