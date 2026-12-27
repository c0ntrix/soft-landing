import { stripVTControlCharacters } from 'node:util';

// Treat model responses, workspace paths and saved observations as text.
// Never replay terminal commands, invisible direction changes or carriage returns.
export function plain(text) {
  return stripVTControlCharacters(String(text)).replaceAll('\r\n', '\n')
    .replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/g, '');
}

// Removing a direction mark can give two different files the same label.
// Escape after JSON encoding so readers can recover the exact spelling.
export function escapeJsonControls(text) {
  return text.replace(/[\x7f-\x9f\u00ad\u200b\u2028\u2029\u2060-\u206f\ufeff\p{Bidi_Control}]/gu,
    c => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'));
}

// Only the generated or RunStore-validated ID belongs in the chat prompt.
// Let the terminal wrap it visually so a copy preserves the full ID.
export function reviewPrompt(id) {
  return [
    'Copy to a chat with Soft Landing',
    'in the original project folder',
    '',
    '  Use Soft Landing. Review this save.',
    '  ' + id,
    '  Check files and unconfirmed actions.',
    '  No edits or retries.',
    '  Report what changed, then stop.',
  ].join('\n');
}

// A snapshot to open in any text editor. Include only the user-facing
// fields and keep multiline entries indented under their original label.
export function formatSavedNotes(note, { id, absent, unchecked }) {
  const saved = note.at.slice(0, 19).replace('T', ' ') + ' UTC';
  const lines = ['Soft Landing', 'Saved ' + saved, id];
  function section(title, items) {
    if (!items?.length) return;
    lines.push('', title);
    for (const item of items) {
      const text = plain(escapeJsonControls(item)).replaceAll('\t', '  ');
      lines.push('  ' + text.replaceAll('\n', '\n    '));
    }
  }
  section('Goal', [note.goal]);
  section('Check before retrying', note.uncertain);
  section('Next step', [note.nextStep]);
  section('Completed', note.completed);
  section('Tests', note.tests);
  section('Still open', note.open);
  if (note.files.length) {
    lines.push('', 'Files at save time');
    for (const file of note.files) {
      const status = absent.includes(file) ? 'Absent' : unchecked.includes(file) ? 'Unchecked' : 'Fingerprinted';
      lines.push('  ' + status.padEnd(15) + escapeJsonControls(JSON.stringify(file)));
    }
  }
  lines.push('', 'Later changes won’t appear here. Verify the last action before repeating it.');
  lines.push('Moved the folder? Use status --pick to review offline.', '', reviewPrompt(id));
  return lines.join('\n') + '\n';
}
