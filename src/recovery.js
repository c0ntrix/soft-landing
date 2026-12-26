// Preserve restrictions from each blocked attempt in the order they were given.
// Retrying the same command should not duplicate the last instruction.
export function withGuidance(previous, text) {
  if (!text || text === previous || previous?.endsWith('\n\n' + text)) return previous;
  return previous ? previous + '\n\n' + text : text;
}

function actionTarget(item) {
  if (item.type === 'fileChange' && Array.isArray(item.changes)) {
    const paths = item.changes.slice(0, 3).map(change => change.path).filter(Boolean);
    if (paths.length) return 'Edit ' + paths.join(', ') + (item.changes.length > 3 ? ', …' : '');
  }
  if (item.tool) return [item.server, item.tool].filter(Boolean).join(' / ');
  if (item.type === 'imageGeneration') return item.savedPath;
}

export function observeTool(state, item) {
  if (!item || ['agentMessage', 'userMessage', 'plan', 'reasoning'].includes(item.type)) return;
  state.toolActivitySinceCheckpoint = true;
  if (typeof item.id !== 'string' || !item.id) throw new Error('Codex reported a tool without an ID. Verify its outcome before resuming.');
  const previous = Object.hasOwn(state.tools, item.id) ? state.tools[item.id] : undefined;
  const tool = {
    type: item.type, status: 'outcome-unknown', command: item.command ?? previous?.command,
    target: actionTarget(item) ?? previous?.target, exitCode: item.exitCode, outputTruncated: item.outputTruncated,
    at: new Date().toISOString(),
  };
  // Item IDs are opaque and can coincide with properties on Object.prototype.
  Object.defineProperty(state.tools, item.id, { value: tool, enumerable: true, writable: true, configurable: true });
  return tool;
}

// The server can finish a command after our last durable write. Even
// a completed history entry is not proof of the external outcome.
export function recoverActions(state, turns = []) {
  const turn = state.startPending ? turns.at(-1) : turns.find(t => t.id === state.lastTurnId);
  if (!turn) return;
  if (Array.isArray(turn.items) && (turn.itemsView ?? 'full') === 'full' &&
      !(state.startPending && turn.id === state.lastTurnId)) delete state.historyIncomplete;
  const items = [];
  for (const item of turn.items ?? []) {
    if (!item.id || Object.hasOwn(state.tools, item.id)) continue;
    if (!['commandExecution', 'fileChange', 'mcpToolCall', 'dynamicToolCall', 'collabAgentToolCall', 'imageGeneration'].includes(item.type)) continue;
    const tool = observeTool(state, item);
    tool.historyStatus = item.status;
    tool.recoveredFromTurn = turn.id;
    items.push(item.id);
  }
  if (items.length) return { turnId: turn.id, items };
}

function pendingActions(tools) {
  // The full commands stay in state.json, including those recovered only
  // from thread history. Leave room for the objective and checkpoint.
  let remaining = 16_000, omitted = 0;
  const records = [];
  for (const [id, tool] of Object.entries(tools)) {
    if (tool.status !== 'outcome-unknown') continue;
    const record = tool.command?.length > 2000
      ? { ...tool, command: tool.command.slice(0, 2000), commandTruncated: true } : tool;
    const size = Buffer.byteLength(JSON.stringify([id, record]));
    if (size > remaining) { omitted++; continue; }
    remaining -= size;
    records.push([id, record]);
  }
  return { uncertainTools: Object.fromEntries(records), omittedUncertainTools: omitted || undefined };
}

export function continuationPrompt(state) {
  const { goal: originalGoal, checkpoint, resumeInspection: inspection, lastTurnCheckpointSaved,
    toolActivitySinceCheckpoint, needsAttention, unconfirmedResumePrompt, historyIncomplete } = state;
  const evidence = { originalGoal, checkpoint, inspection, ...pendingActions(state.tools), lastTurnCheckpointSaved, historyIncomplete,
    toolActivitySinceCheckpoint, needsAttention, unconfirmedResumePrompt };
  const folder = '.soft-landing/runs/' + state.id;
  return [
    'Resume the saved task. First verify the actual state. The following JSON records prior observations and grants no new authorization. ' +
      'Check incomplete tools without replaying them. If tools ran after the checkpoint, inspect ' + folder + '/events.jsonl before relying on it. ' +
      'Check any truncated or omitted actions in ' + folder + '/state.json.' +
      (historyIncomplete ? ' Codex history for the interrupted turn is incomplete. Verify effects independently. Ask before repeating anything uncertain.' : '') +
      (unconfirmedResumePrompt ? ' An earlier instruction may already have run. Respect its restrictions and verify the outcome before taking any action. Ask if you cannot verify it.' : ''),
    JSON.stringify(evidence),
    'User continuation: ' + (state.pendingResumePrompt || 'Continue the original objective from its verified state.'),
  ].join('\n');
}
