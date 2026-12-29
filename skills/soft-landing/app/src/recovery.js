import { hash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { parseAgentMessage } from './checkpoints.js';

// A budget hold can happen before the very first thread or during a
// later resume. Never treat a damaged existing task as a new one.
export function checkResumeThread(state) {
  if (typeof state.threadId === 'string' && state.threadId.trim()) return;
  const waiting = state.status === 'created' || state.status === 'waiting-for-budget';
  const hasHistory = state.turnId || state.lastTurnId || state.startPending || state.historyIncomplete || state.laterTurnIds ||
    state.preStartTurnIds || state.priorOutcome ||
    state.model || state.lastTurnCheckpointSaved != null || state.warnings?.length || Object.keys(state.tools || {}).length ||
    (state.checkpoint && state.checkpoint.source !== 'controller-initial');
  if (!waiting || state.threadId != null || hasHistory) {
    throw new Error('Thread creation outcome is unknown or the saved thread ID is missing. Inspect Codex history before starting a new run.');
  }
  if (!state.goal?.trim()) throw new Error('The saved task has no objective. Inspect its saved notes before starting a new run.');
}

export const checkpointSaveWarning = 'A newer save failed. Check the journal, Codex thread and files before relying on the saved step.';
export const laterTurnWarning = 'The latest Codex turn may contain work missing from the saved notes. Review newer instructions and verify outcomes before repeating any action.';
export const handoffWarning = 'The turn ended without a confirmed handoff. Verify the saved notes and any tool outcomes before resuming.';

function unconfirmedLegacyHandoff(state) {
  // A retry can replace "paused" with a quota hold, but the original
  // request and its receipt stay attached to the turn that ended.
  let requested = state.status === 'paused';
  for (const record of state.warnings || []) {
    if (!state.lastTurnId || record.turnId !== state.lastTurnId) continue;
    const handoff = record.handoff ?? (state.config?.mode === 'pause' ||
      (Array.isArray(record.warnings) && record.warnings.some(w => w?.severity === 'handoff')));
    if (handoff !== true) continue;
    if (record.status === 'accepted' && record.acceptedTurnId === state.lastTurnId) return false;
    requested = true;
  }
  return requested;
}

// Beta 1 replaced the monitor on every save, even after a rollback. It
// never wrote the ordinary usage flag or maintained the newer timestamps
// and checkpoint flags. Interpret those records the same way in every view.
export function readLegacyState(state, latestTurnEvent) {
  if (!state.monitor?.sent || state.monitor.ordinaryUsageBlocked !== undefined) return state;
  delete state.updatedAt;
  delete state.lastTurnCheckpointSaved;
  const checkpoint = Date.parse(state.checkpoint?.at);
  if (Object.values(state.tools || {}).some(tool => Date.parse(tool.at) > checkpoint)) {
    state.toolActivitySinceCheckpoint = true;
  }
  if (state.threadId && !state.turnId) {
    // A beta 1 retry could erase both the error and the active turn ID.
    const retry = ['waiting-for-budget', 'ready'].includes(state.status);
    const event = retry && latestTurnEvent?.();
    if (event?.type === 'turn-start-requested' || (state.status === 'needs-attention' && state.error)) {
      state.startPending = true;
      state.startAfterTurnId = state.lastTurnId;
      state.historyIncomplete = true;
    } else if (retry && (!event?.data?.id || event.data.id !== state.lastTurnId)) {
      // Only an unverified retry needs this extra history check. Keep the
      // saved flag until a successful thread load, even across more holds.
      state.legacyRetry = true;
    } else if (['interrupted', 'failed'].includes(retry ? event.data.status : state.status)) {
      state.historyIncomplete = true;
    }
    if ((retry || state.status === 'paused') && unconfirmedLegacyHandoff(state)) {
      if (state.status !== 'waiting-for-budget') state.status = 'needs-attention';
      state.needsAttention ||= handoffWarning;
    }
  }
  return state;
}

export const reviewOutcomes = ['failed', 'interrupted', 'needs-attention'];

export function outcomeWarning(state) {
  const status = state.priorOutcome ?? state.status;
  if (status === 'failed' || status === 'interrupted') {
    const outcome = status === 'failed' ? 'failed' : 'was interrupted';
    return `The last Codex turn ${outcome}. Check for partial work offline before continuing.`;
  }
  if (status === 'needs-attention' && !state.needsAttention) {
    return 'This task needs attention. Review it offline before continuing.';
  }
}

export function prepareHistory(state) {
  // A quota hold describes this attempt. Keep the last turn's outcome
  // separate until Codex acknowledges a new turn.
  if (reviewOutcomes.includes(state.status)) state.priorOutcome ??= state.status;
  if (state.status === 'starting' && !state.turnId) state.startPending = true;
  if (state.turnId || state.startPending) state.historyIncomplete = true;
  if (state.turnId) {
    state.lastTurnId = state.turnId;
    state.incompleteTurnIds = [...new Set([...(state.incompleteTurnIds || []), state.turnId])];
  }
  state.turnId = null;
}

const separator = '\n\n';
const append = (previous, text) => previous ? previous + separator + text : text;

// A retry matches the last complete instruction, never just its final paragraph.
export function queueGuidance(state, text) {
  const previous = state.pendingResumePrompt;
  if (!text || text === previous?.slice(state.pendingGuidanceStart)) return;
  state.pendingGuidanceStart = previous ? previous.length + separator.length : 0;
  state.pendingResumePrompt = append(previous, text);
}

// From the last save before dispatch, treat the instructions as possibly
// delivered. Only a definite rejection or a local hold can roll this back.
const startFields = ['lastTurnCheckpointSaved', 'startPending', 'startAfterTurnId', 'pendingHistoryTurnId', 'pendingHistoryGap',
  'pendingResumePrompt', 'pendingGuidanceStart', 'unconfirmedResumePrompt', 'preStartTurnIds'];

export function beginTurn(state, lastSeenTurnId, knownTurns) {
  const previous = Object.fromEntries(startFields.map(key => [key, state[key]]));
  if (state.pendingResumePrompt) {
    state.unconfirmedResumePrompt = append(state.unconfirmedResumePrompt, state.pendingResumePrompt);
    delete state.pendingResumePrompt;
    delete state.pendingGuidanceStart;
  }
  state.startPending = true;
  state.startAfterTurnId = lastSeenTurnId ?? state.lastTurnId;
  // Acknowledging a new turn clears the review warning, but an older turn
  // ID must never count as a new receipt, even across several resumes.
  if (knownTurns?.size) state.preStartTurnIds = [...knownTurns].filter(id => typeof id === 'string' && id.trim());
  // A truncated snapshot can hide earlier manual work. Without a trusted
  // boundary, a lost receipt cannot be reconstructed from a sole successor.
  if (state.laterTurnIds && (!lastSeenTurnId || !state.laterTurnIds.includes(lastSeenTurnId))) {
    state.pendingHistoryTurnId = null;
  } else delete state.pendingHistoryTurnId;
  delete state.pendingHistoryGap;
  state.lastTurnCheckpointSaved = false;
  return previous;
}

export function confirmTurn(state, previous) {
  delete state.startPending;
  delete state.startAfterTurnId;
  // This receipt only covers instructions sent with this turn. An earlier
  // lost receipt stays uncertain even if every later turn succeeds.
  if (previous.pendingResumePrompt) state.priorGuidance = append(state.priorGuidance, previous.pendingResumePrompt);
  if (previous.unconfirmedResumePrompt) state.unconfirmedResumePrompt = previous.unconfirmedResumePrompt;
  else delete state.unconfirmedResumePrompt;
}

function actionTarget(item) {
  if (item.type === 'fileChange' && Array.isArray(item.changes)) {
    const paths = item.changes.slice(0, 3).map(change =>
      change?.kind?.move_path ? change.path + ' → ' + change.kind.move_path : change?.path).filter(Boolean);
    if (paths.length) return 'Edit ' + paths.join(', ') + (item.changes.length > 3 ? ', …' : '');
  }
  if (item.tool) return [item.type === 'dynamicToolCall' ? item.namespace : item.server, item.tool].filter(Boolean).join(' / ');
  if (item.type === 'imageGeneration') return item.savedPath;
}

// Messages and lifecycle markers are context, even when they share an ID
// with an action. Treat unfamiliar tools conservatively in both streams.
const contextItems = new Set(['agentMessage', 'userMessage', 'plan', 'reasoning', 'hookPrompt',
  'functionCallOutput', 'subAgentActivity', 'enteredReviewMode', 'exitedReviewMode', 'contextCompaction']);
const readOnlyTools = new Set(['imageView', 'webSearch', 'sleep']);
const isTool = item => item && !contextItems.has(item.type);
const fullItems = turn => Array.isArray(turn.items) && (turn.itemsView ?? 'full') === 'full';

// Keep only a fixed-size receipt for each completed message in a long turn.
export class StreamedMessages {
  #ids = new Map();
  #checkpointTexts = new Map();
  receipts = [];

  compare(item, hasCheckpoint) {
    const receipt = hash('sha256', JSON.stringify([item.id, item.text]));
    const id = typeof item.id === 'string' && item.id ? hash('sha256', item.id) : null;
    const previous = id && this.#ids.get(id);
    const duplicate = previous?.receipt === receipt;
    const conflict = previous && !duplicate && (hasCheckpoint || previous.hasCheckpoint);
    return { receipt, id, duplicate, conflict };
  }

  record(item, hasCheckpoint) {
    const { receipt, id, duplicate, conflict } = this.compare(item, hasCheckpoint);
    if (duplicate) return 'duplicate';
    // Keep conflicting observations in order so the final item list cannot
    // silently replace a disputed message with a different snapshot.
    this.receipts.push(receipt);
    if (conflict) return 'conflict';
    if (id) this.#ids.set(id, { receipt, hasCheckpoint });
    if (hasCheckpoint) {
      // Identical text can be a new save under a different ID. If either
      // ID is missing, we cannot tell a new save from a redelivery.
      const text = hash('sha256', JSON.stringify([item.text]));
      const seen = this.#checkpointTexts.get(text);
      this.#checkpointTexts.set(text, Boolean(id || seen));
      if (seen === false || (!id && seen)) return 'conflict';
    }
    return 'new';
  }
}

// Only a live completion can supply a missing snapshot. Earlier notes
// cannot be paired with files observed after a subsequent tool or on resume.
export function completionCheckpoint(turn, messages, toolIds) {
  if (!Array.isArray(turn.items)) return;
  const warning = 'The final save could not be verified. Check the Codex thread and files before relying on the saved step.';
  const streamed = messages.receipts;
  const ids = new Set(), missing = new Set(toolIds);
  const full = fullItems(turn);
  let trusted = full, matched = 0, laterTool = false;
  let pending, unseen = false;
  for (const item of turn.items) {
    if (!item?.type) { trusted = false; continue; }
    if (isTool(item)) {
      if (typeof item.id !== 'string' || !item.id) trusted = false;
      missing.delete(item.id);
      if (pending) laterTool = true;
      continue;
    }
    if (item.type !== 'agentMessage') continue;
    if (typeof item.id !== 'string' || !item.id || ids.has(item.id)) trusted = false;
    ids.add(item.id);
    const { blocks } = parseAgentMessage(item.text);
    const { receipt, conflict } = messages.compare(item, blocks.length > 0);
    // The full list can repeat the original after a contradiction, or
    // replace the checkpoint with plain text under the same message ID.
    if (full && conflict) return { warning };
    const known = streamed[matched] === receipt;
    if (known) matched++;
    const last = blocks.at(-1);
    if (!last) continue;
    const valid = blocks.findLast(block => block.checkpoint);
    if (known) {
      // Only a valid save supersedes the missed one. A later malformed
      // attempt was already reported, so preserve its flag without replay.
      if (valid) pending = null;
      else if (pending) pending.invalidCheckpoint = true;
    } else {
      unseen = true;
      // Only the last valid block can describe the final files. Keep any
      // later invalid attempt visible without taking another snapshot.
      if (valid || laterTool || !pending) pending = { id: item.id, blocks: valid ? [valid] : [], invalidCheckpoint: false };
      if (last.error) pending.blocks.push(last);
      laterTool = false;
    }
  }
  if (!unseen || (!pending && matched === streamed.length)) return;
  if (!trusted || matched !== streamed.length || missing.size || laterTool) return { warning };
  return pending;
}

// A historical message may be newer than the last local snapshot, but
// the files available during thread/resume can already include manual edits.
function checkHistoricalCheckpoint(state, turn) {
  let checkpoint, invalid = false, hasMessages = false;
  for (let i = turn.items.length - 1; i >= 0; i--) {
    const item = turn.items[i];
    if (item?.type !== 'agentMessage') continue;
    hasMessages = true;
    const { blocks } = parseAgentMessage(item.text);
    if (blocks.at(-1)?.error) invalid = true;
    checkpoint = blocks.findLast(block => block.checkpoint)?.checkpoint;
    if (checkpoint) break;
  }
  const changed = checkpoint && Object.keys(checkpoint)
    .some(key => !isDeepStrictEqual(checkpoint[key], state.checkpoint?.[key]));
  // Older servers can omit itemsView. Without messages, require explicit completeness.
  const missing = state.lastTurnCheckpointSaved && !checkpoint && (hasMessages || turn.itemsView === 'full');
  if (missing || changed || (invalid && !state.invalidCheckpoint)) {
    state.needsAttention ||= 'The last save in Codex history differs from the local save. Check the thread and current files before relying on the saved step.';
  }
}

function multiStepEdit(item) {
  return item.type === 'fileChange' && Array.isArray(item.changes) &&
    (item.changes.length > 1 || Boolean(item.changes[0]?.kind?.move_path));
}

// Keep ordinary keys compatible with old runs. An opaque ID can itself look
// like a generated key, so check the original ID at every occupied slot.
function toolKey(tools, item, turnId) {
  let key = item.id;
  for (let n = 1; Object.hasOwn(tools, key); n++) {
    const known = tools[key];
    const origin = known.turnId ?? known.recoveredFromTurn ?? known.unconfirmedTurnId;
    // Older live receipts have no turn ID. Compare the evidence they do
    // have, without treating absent fields in a partial history as changes.
    const different = (known.itemId ?? key) !== item.id ||
      (known.type && known.type !== item.type) ||
      (origin && turnId && origin !== turnId) ||
      (known.command && item.command && known.command !== item.command) ||
      (item.tool && known.target && known.target !== actionTarget(item)) ||
      (known.status === 'completed' && toolOutcome(item) === 'failed');
    if (!different) break;
    key = item.id + '#' + n;
  }
  return key;
}

export function observeTool(state, item, turnId = state.turnId) {
  if (!isTool(item)) return;
  if (typeof item.id !== 'string' || !item.id) throw new Error('Codex reported a tool without an ID. Verify its outcome before resuming.');
  return recordTool(state, item, toolKey(state.tools, item, turnId), state.turnId);
}

function recordTool(state, item, key, turnId) {
  state.toolActivitySinceCheckpoint = true;
  const previous = Object.hasOwn(state.tools, key) ? state.tools[key] : undefined;
  const tool = {
    type: item.type, status: 'outcome-unknown', command: item.command ?? previous?.command,
    target: actionTarget(item) ?? previous?.target, exitCode: item.exitCode, outputTruncated: item.outputTruncated,
    at: new Date().toISOString(),
  };
  if (key !== item.id) tool.itemId = item.id;
  if (turnId) tool.turnId = turnId;
  if (multiStepEdit(item) || previous?.multiStepEdit) tool.multiStepEdit = true;
  // Item IDs are opaque and can coincide with properties on Object.prototype.
  Object.defineProperty(state.tools, key, { value: tool, enumerable: true, writable: true, configurable: true });
  return tool;
}

// item/completed ends a stream. It doesn't make a timeout, an in-progress
// result or a contradiction into a receipt for the underlying action.
export function toolOutcome(item) {
  const { status, exitCode } = item;
  if (status === 'failed' || status === 'declined') return status;
  if ((status != null && status !== 'completed') || item.error != null || item.failure != null || item.success === false) {
    return 'outcome-unknown';
  }
  if (item.type === 'commandExecution' && Number.isInteger(exitCode)) return exitCode === 0 ? 'completed' : 'failed';
  return status === 'completed' || readOnlyTools.has(item.type) ? 'completed' : 'outcome-unknown';
}

// A lost start receipt identifies at most one new turn after our last one.
// Never guess among multiple candidates, or use the previous turn itself.
function pendingStartId(turns, state) {
  const previous = state.startAfterTurnId ?? state.lastTurnId;
  const index = previous ? turns.findIndex(turn => turn.id === previous) : -1;
  // Missing history can improve on retry. Multiple successors cannot
  // become a unique match just because compaction later hides one.
  if ((previous && index < 0) || turns.length === index + 1) return;
  const id = turns.at(-1)?.id;
  if (turns.length !== index + 2 || typeof id !== 'string' || !id.trim() || id === state.lastTurnId) return null;
  if (state.preStartTurnIds?.includes(id)) return null;
  const seen = new Set(turns.map(turn => turn.id));
  if (seen.size !== turns.length) return null;
  if (state.lastTurnId && !seen.has(state.lastTurnId)) return;
  const provisional = Object.values(state.tools || {}).map(tool => tool.unconfirmedTurnId).filter(Boolean);
  if (!provisional.includes(id) && (state.incompleteTurnIds?.some(turnId => !seen.has(turnId)) ||
      provisional.some(turnId => !seen.has(turnId)))) return;
  return id;
}

// Keep each interruption until that particular turn has a full item list.
// Older saves have only the flag and last turn ID. A null ID is a gap
// that another turn's history cannot resolve.
export function recoverActions(state, history) {
  const turns = history ?? [];
  const legacy = state.historyIncomplete && !state.startPending ? [state.lastTurnId ?? null] : [];
  const missing = new Set(state.incompleteTurnIds ?? legacy);
  // A second quota check can block after history was loaded. Reuse that
  // inspection on retry, even if compaction now leaves a different candidate.
  if (state.startPending && state.pendingHistoryTurnId === undefined) {
    const id = pendingStartId(turns, state);
    if (id === undefined) {
      // Only a placeholder created for this start can be cleared later.
      if (!missing.has(null)) state.pendingHistoryGap = true;
    } else {
      state.pendingHistoryTurnId = id;
      if (state.pendingHistoryGap) missing.delete(null);
      delete state.pendingHistoryGap;
    }
    missing.add(id ?? null);
  }
  if (state.startPending && state.pendingHistoryTurnId === null) missing.add(null);
  const target = state.startPending ? state.pendingHistoryTurnId : state.turnId ?? state.lastTurnId;
  if (state.legacyRetry) {
    // The last known turn might itself have been interrupted. Only a
    // single additional turn can be attributed to an unacknowledged start.
    if (state.lastTurnId) missing.add(state.lastTurnId);
    if (!history || (turns.length && turns.at(-1)?.id !== state.lastTurnId)) {
      missing.add(pendingStartId(turns, state) ?? null);
    }
    delete state.legacyRetry;
  }
  const recovered = [];
  for (const turn of turns) {
    if (!turn.id || (turn.id !== target && !missing.has(turn.id))) continue;
    const items = [];
    const full = fullItems(turn);
    if (full && !state.turnId && turn.id === target) checkHistoricalCheckpoint(state, turn);
    if (full) missing.delete(turn.id);
    else if (turn.id === state.turnId && ['interrupted', 'failed'].includes(turn.status)) missing.add(turn.id);
    for (const item of Array.isArray(turn.items) ? turn.items : []) {
      if (!item?.type) { missing.add(turn.id); continue; }
      // A missed view, search or wait has no lasting effect to verify.
      if (!isTool(item) || readOnlyTools.has(item.type)) continue;
      if (typeof item.id !== 'string' || !item.id) { missing.add(turn.id); continue; }
      const key = toolKey(state.tools, item, turn.id);
      if (Object.hasOwn(state.tools, key)) {
        // A start may precede the final path, image location or process exit.
        // Fill missing details without turning history into a live receipt.
        const known = state.tools[key];
        if (known.type === item.type && known.status === 'outcome-unknown') {
          known.target ??= actionTarget(item);
          known.command ??= item.command;
          if (item.exitCode !== undefined) known.exitCode ??= item.exitCode;
          if (item.status && (!known.historyStatus || known.historyStatus === 'inProgress')) known.historyStatus = item.status;
          if (multiStepEdit(item)) known.multiStepEdit = true;
        }
        continue;
      }
      // Even a completed history entry is not proof of the external outcome.
      const tool = recordTool(state, item, key);
      tool.historyStatus = item.status;
      tool.recoveredFromTurn = turn.id;
      items.push(key);
    }
    if (items.length) recovered.push({ turnId: turn.id, items });
  }
  if (missing.size) {
    state.historyIncomplete = true;
    state.incompleteTurnIds = [...missing];
  } else {
    delete state.historyIncomplete;
    delete state.incompleteTurnIds;
  }
  return recovered;
}

// Older saves have no interrupt marker. A timeout (124) or a shell exit
// of 128 + signal (1–31) is a reason to check for writes, not proof of one.
export function possiblePartialEffects(tool) {
  if (!tool) return false;
  // Beta 2 defaulted missing statuses to "completed" regardless of the exit
  // code. Apply the current checks without changing the saved observation.
  const status = tool.status === 'outcome-unknown' ? tool.historyStatus : toolOutcome(tool);
  if (status !== 'failed') return false;
  // A remote tool can fail after submitting a request.
  if (tool.type === 'mcpToolCall' || tool.type === 'dynamicToolCall') return true;
  // A move or batch may have written one path before another failed.
  if (tool.type === 'fileChange') return tool.multiStepEdit === true;
  // Missing exits and a success code on a failed command are inconclusive.
  if (tool.type !== 'commandExecution') return false;
  const { exitCode } = tool;
  return tool.interruptRequested === true || !Number.isInteger(exitCode) || exitCode <= 0 ||
    exitCode === 124 || (exitCode >= 129 && exitCode <= 159);
}

export function needsVerification(tool) {
  if (readOnlyTools.has(tool?.type)) return false;
  // Earlier versions stored raw statuses, including timeouts.
  return Boolean(tool) && (toolOutcome(tool) === 'outcome-unknown' || possiblePartialEffects(tool));
}

// Give the interrupted turn space before applying preview and prompt limits.
// Keep the original order within each group. Recovery time is not execution time.
export function actionsToVerify(state) {
  const turn = state.startPending ? state.pendingHistoryTurnId : state.turnId ?? state.lastTurnId;
  const current = [], other = [];
  for (const entry of Object.entries(state.tools || {})) {
    const tool = entry[1];
    if (!needsVerification(tool)) continue;
    const origin = tool.turnId ?? tool.recoveredFromTurn ?? tool.unconfirmedTurnId;
    if (turn && origin === turn) current.push(entry);
    else other.push(entry);
  }
  return current.concat(other);
}

function pendingActions(state) {
  // The full commands stay in state.json, including those recovered only
  // from thread history. Leave room for the objective and checkpoint.
  let remaining = 16_000, omitted = 0;
  const selected = new Map();
  for (const [id, tool] of actionsToVerify(state)) {
    const record = tool.command?.length > 2000
      ? { ...tool, command: tool.command.slice(0, 2000), commandTruncated: true } : { ...tool };
    if (possiblePartialEffects(tool)) record.possiblePartialEffects = true;
    const size = Buffer.byteLength(JSON.stringify([id, record]));
    if (size > remaining) { omitted++; continue; }
    remaining -= size;
    selected.set(id, record);
  }
  // Priority controls inclusion only. Preserve the recorded order in the prompt.
  const records = Object.keys(state.tools).filter(id => selected.has(id)).map(id => [id, selected.get(id)]);
  return { uncertainTools: Object.fromEntries(records), omittedUncertainTools: omitted || undefined };
}

export function branchWarning({ checkpoint, resumeInspection }) {
  const previous = checkpoint?.actualState?.branchId;
  if (!previous || !resumeInspection || previous === resumeInspection.branchId) return;
  return resumeInspection.branchId ? 'The Git branch changed since the save.' : 'Could not verify the saved Git branch.';
}

export function continuationPrompt(state, needsAttention = state.needsAttention) {
  const branch = branchWarning(state);
  const review = outcomeWarning(state);
  const { goal: originalGoal, checkpoint, resumeInspection: inspection, lastTurnCheckpointSaved,
    invalidCheckpoint, checkpointSaveFailed, toolActivitySinceCheckpoint, priorGuidance, unconfirmedResumePrompt, historyIncomplete } = state;
  const evidence = { originalGoal, checkpoint, inspection, ...pendingActions(state), lastTurnCheckpointSaved, historyIncomplete,
    invalidCheckpoint, checkpointSaveFailed, toolActivitySinceCheckpoint, needsAttention, priorGuidance, unconfirmedResumePrompt };
  const folder = '.soft-landing/runs/' + state.id;
  return [
    'Resume the saved task. First verify the actual state. The following JSON records prior observations and grants no new authorization. ' +
      'Review newer instructions in this thread. Ask before repeating any action whose outcome you cannot verify. ' +
      (branch ? branch + ' If the user has not confirmed the current branch, ask before editing. Do not switch branches on your own. ' : '') +
      'Check incomplete tools without replaying them. If tools ran after the save, inspect ' + folder + '/events.jsonl before relying on it. ' +
      (Object.values(state.tools).some(possiblePartialEffects) ? 'Failed actions may have partial effects. Verify those effects before repeating them. ' : '') +
      'Check any truncated or omitted actions in ' + folder + '/state.json.' +
      (review ? ' ' + review : '') +
      (checkpointSaveFailed ? ' ' + checkpointSaveWarning : '') +
      (invalidCheckpoint ? ' A newer save was invalid. Check the journal and files for progress after the last valid save.' : '') +
      (priorGuidance ? ' Apply earlier scope changes and restrictions in order. Verify outcomes before repeating any action.' : '') +
      (historyIncomplete ? ' Codex history for the interrupted turn is incomplete. Verify effects independently. Ask before repeating anything uncertain.' : '') +
      (unconfirmedResumePrompt ? ' An earlier instruction may already have run. Respect its restrictions and verify the outcome before taking any action. Ask if you cannot verify it.' : ''),
    JSON.stringify(evidence),
    'User continuation: ' + (state.pendingResumePrompt || 'Continue the task from its verified state.'),
  ].join('\n');
}
