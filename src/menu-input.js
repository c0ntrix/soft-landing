import { createInterface } from 'node:readline';
import { stdin, stdout } from 'node:process';

export const unsafeInput = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/;
const readlineEdits = new Set(['a', 'b', 'd', 'e', 'f', 'k', 'l', 'n', 'p', 'u', 'w', 'y']);

export async function ask(text, { multiline = false } = {}) {
  if (stdin.readableEnded) return null;
  const terminal = !!(stdin.isTTY && stdout.isTTY);
  const bracketedPaste = terminal && multiline && process.env.TERM !== 'dumb';
  const rl = createInterface({ input: stdin, output: stdout, terminal, prompt: text, crlfDelay: Infinity });
  const lines = [];
  let answer, pastedTail, invalid = false, pasting = false;
  let singleKey, typed, erased;
  function onData(chunk) {
    if (terminal) {
      singleKey = chunk.length === 1;
      typed = erased = false;
    }
    // Readline keeps an unfinished line private for redirected input.
    else if (answer !== undefined && !/[\r\n]$/.test(chunk)) invalid = true;
  }
  function onKey(character, key) {
    if (key.name === 'paste-start') pasting = true;
    else if (key.name === 'paste-end') {
      pasting = false;
      // Enter can arrive after the paste marker, completing a literal "." or "/cancel".
      pastedTail = rl.line;
    } else if (!pasting && singleKey && key.ctrl && readlineEdits.has(key.name)) return;
    else if (unsafeInput.test(key.sequence) && (pasting || (key.ctrl && !key.code) || !key.name || key.name === 'undefined')) invalid = true;
    else if (key.name === 'backspace' || key.name === 'delete' || (key.meta && key.name === 'd')) erased = true;
    else if (character && key.name !== 'return' && key.name !== 'enter') typed = true;
  }
  if (terminal) {
    stdin.prependListener('data', onData);
    stdin.on('keypress', onKey);
  } else stdin.on('data', onData);
  rl.on('SIGTSTP', () => rl.close());
  try {
    // Supporting terminals mark pasted text, so a literal dot inside it is safe.
    if (bracketedPaste) stdout.write('\x1b[?2004h');
    await new Promise(resolve => {
      rl.once('close', resolve);
      // A single paste can emit many lines before readline yields to the next question.
      rl.on('line', line => {
        const literal = pasting || line === pastedTail;
        pastedTail = undefined;
        // Keep fast corrections, but reject unmarked input that also submits
        // the edited answer in the same read (e.g. "n", Backspace, "y", Enter).
        if (answer !== undefined || unsafeInput.test(line) || (typed && erased)) invalid = true;
        typed = erased = false;
        if (!multiline) answer = line.trim();
        else if (!literal && line === '.') answer = lines.join('\n').trim();
        else if (!literal && line === '/cancel') answer = null;
        else {
          lines.push(line);
          rl.setPrompt('');
          return;
        }
        resolve();
      });
      rl.prompt();
    });
    if (rl.closed || stdin.readableEnded) return null;
    if (invalid || rl.line || pasting) {
      console.error('\nNotice: Unexpected input. Use plain text and answer one prompt at a time.');
      return null;
    }
    return answer;
  } finally {
    if (bracketedPaste) stdout.write('\x1b[?2004l');
    stdin.off('keypress', onKey);
    stdin.off('data', onData);
    rl.close();
  }
}

export async function confirm(prompt, options = []) {
  while (true) {
    const answer = (await ask(prompt))?.toLowerCase();
    if (!answer || answer === 'n' || answer === 'no' || answer === '/cancel') return;
    if (answer === 'y' || answer === 'yes') return 'y';
    if (options.includes(answer)) return answer;
    console.error('Choose ' + ['y', 'n', ...options].join(', ') + ' or press Enter to cancel.');
  }
}

// Readline pauses stdin between prompts. Discard input while Codex is busy.
// In cooked mode the OS would hold even a single "y" until the next Enter.
export async function discardInputWhile(action) {
  const raw = stdin.isTTY && stdin.setRawMode;
  const interrupt = data => {
    for (const key of data) {
      if (key !== 3 && key !== '\x03') continue;
      // Preserve the controller's first and second Ctrl+C handlers.
      if (!process.emit('SIGINT')) {
        stdin.setRawMode(false);
        process.kill(process.pid, 'SIGINT');
        return;
      }
    }
  };
  if (raw) {
    stdin.setRawMode(true);
    stdin.on('data', interrupt);
  }
  stdin.resume();
  try { return await action(); }
  finally {
    stdin.pause();
    if (raw) {
      stdin.off('data', interrupt);
      stdin.setRawMode(false);
    }
  }
}
