// Keep the existing command tail. Other payloads share a text and entry
// budget per item, including nested MCP results and individual file diffs.
const maxText = 16_000;
const maxEntries = 512;
const maxChanges = 200;

export function journalItem(item) {
  if (item.type === 'commandExecution') {
    const output = item.aggregatedOutput;
    return output?.length > maxText
      ? { ...item, aggregatedOutput: output.slice(-maxText), outputTruncated: true }
      : item;
  }
  if (['agentMessage', 'userMessage', 'plan'].includes(item.type)) return item;

  const record = { ...item };
  let remaining = maxText / 4;
  let entries = maxEntries / 4;
  function omit() { record.outputTruncated = true; }

  // MCP arguments, results and web search hits can be arbitrary JSON. Stop
  // walking at the limit instead of stringifying the entire response first.
  function excerpt(value, depth = 0) {
    if (typeof value === 'string') {
      if (/^data:[^,]{0,256};base64,/i.test(value)) return omit();
      const length = Math.min(value.length, remaining, maxText / 2);
      if (length < value.length) {
        omit();
        if (!length) return;
      }
      remaining -= length;
      return value.slice(0, length);
    }
    if (!value || typeof value !== 'object') return value;
    if (depth >= 8) return omit();
    if (Array.isArray(value)) {
      const result = [];
      for (const child of value) {
        if (!remaining || --entries < 0) { omit(); break; }
        result.push(excerpt(child, depth + 1));
      }
      return result;
    }
    const fields = [];
    for (const key in value) {
      if (!Object.hasOwn(value, key)) continue;
      if (--entries < 0 || key.length > remaining) { omit(); break; }
      if (typeof value[key] === 'string' && (['blob', 'base64', 'encrypted_content'].includes(key) ||
          (key === 'data' && ['image', 'audio'].includes(value.type)))) {
        omit(); continue;
      }
      remaining -= key.length;
      fields.push([key, excerpt(value[key], depth + 1)]);
    }
    return Object.fromEntries(fields);
  }

  // Keep short inputs such as paths and IDs. At most a quarter of the
  // budget goes to arguments, leaving the rest for the outcome.
  if (item.arguments != null) record.arguments = excerpt(item.arguments);
  remaining += maxText * 3 / 4;
  entries += maxEntries * 3 / 4;

  if (item.type === 'fileChange' && Array.isArray(item.changes)) {
    // One large diff must not hide the paths or moves that follow it.
    record.changes = item.changes.slice(0, maxChanges).map(change => ({ ...change, diff: excerpt(change.diff) }));
    if (item.changes.length > maxChanges) {
      record.changeCount = item.changes.length;
      omit();
    }
  }
  if (item.type === 'imageGeneration' && item.result) {
    delete record.result;
    omit();
  }

  // A large _meta can precede both kinds of MCP output on the wire.
  if (item.type === 'mcpToolCall' && Array.isArray(item.result?.content)) {
    const { content, _meta, ...rest } = item.result;
    record.result = { content, ...rest };
    if (_meta !== undefined) record.result._meta = _meta;
  }

  // Give errors and output priority over metadata.
  for (const key of ['error', 'result', 'contentItems', 'output', 'results', 'agentsStates',
    'prompt', 'review', 'imageMetadata', 'revisedPrompt', 'fragments']) {
    if (record[key] != null) record[key] = excerpt(record[key]);
  }
  return record;
}
