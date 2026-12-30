import { readdirSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { stdout } from 'node:process';
import { checkedFolder } from './inputs.js';
import { relativeFile } from './portable.js';
import { ask } from './menu-input.js';
import { listRuns, taskHeading } from './runs.js';
import { inspectCheckpointFiles, manualCopyHint, UnverifiedCopyError, portablePrefix, RunStore, runsRoot } from './store.js';
import { highlight, localTime, plain, shortGoal, statusLabel, previewOverflows, taskOverview, taskPreview } from './terminal.js';

export async function pickTask(folder, { exit = 'back', onEmpty } = {}) {
  // Use only the path list already loaded for this project. Bound retained
  // metadata even for unusually large or edited state files.
  const runs = listRuns(folder.cwd, { select(run, at) {
    const row = taskHeading(run, at);
    const files = run.checkpoint?.files;
    if (!files?.length) return row;
    let remaining = 32 * 1024;
    row.paths = [];
    for (const [index, file] of files.entries()) {
      if (run.cwd !== folder.cwd || index >= 200 || file.length > remaining) {
        row.partial = true;
        break;
      }
      remaining -= file.length;
      // Check saved spelling only. Never resolve paths while filtering.
      const path = file.replaceAll('\\', '/');
      if (!relativeFile(path)) {
        row.partial = true;
        continue;
      }
      row.paths.push(path.toLowerCase());
    }
    return row;
  } });
  if (!runs.length) {
    console.log('No tasks in this project yet.');
    onEmpty?.();
    return;
  }
  const selected = await chooseTask(runs, exit);
  if (!selected) return;
  // Recheck the selected folder and reload the record after the user chose it.
  const cwd = checkedFolder(folder);
  let state;
  try { state = new RunStore(cwd, selected.id).load(); }
  catch (error) {
    if (error instanceof UnverifiedCopyError) throw new Error(error.message + ' ' + manualCopyHint);
    throw error;
  }
  // Portable saves get new IDs. Check names only and keep the original
  // selection even if a different task now occupies that number.
  if (state.kind === 'portable') {
    const seen = new Set(runs.map(run => run.id));
    if (readdirSync(runsRoot(cwd)).some(id => id.startsWith(portablePrefix) && !seen.has(id))) {
      console.log(highlight('Another save arrived while you were choosing. Showing your selection. Reopen the list before continuing.', 'yellow'));
    }
  }
  return state;
}

async function chooseTask(all, exit) {
  let runs = all;
  const warning = all.some(run => run.status === 'unreadable') ? 'An unreadable save may be newer.'
    : all.some(run => !run.at && run.id.startsWith(portablePrefix)) ? 'An undated save may be newer.' : '';
  const partial = all.some(run => run.partial);
  // Leave room for the wrapped range, navigation keys and warning on small screens.
  const reserved = ((stdout.columns || 80) <= 40 ? 8 : 6) + (warning ? 2 : 0) + (partial ? 1 : 0);
  const pageSize = Math.max(2, Math.min(8, Math.floor(((stdout.rows || 24) - reserved) / 2)));
  let first = 0;
  while (true) {
    const width = (stdout.columns || 80) - 1;
    const compact = width < 40;
    const end = Math.min(first + pageSize, runs.length);
    const range = runs.length > pageSize ? `${first + 1}–${end} of ${runs.length}` : '';
    const filtered = runs !== all;
    const title = filtered ? (runs.length ? 'Matches' : 'No matches') : 'Saved tasks';
    const hint = filtered ? '/ to clear' : '/text: goal, ID, file';
    const heading = [title, 'Most recent first', range, hint].filter(Boolean).join('   ·   ');
    const label = title + ' · ' + hint;
    const brief = [label.length <= width ? label : title, range].filter(Boolean).join('\n');
    console.log('\n' + highlight(heading.length <= width ? heading : brief) + '\n');
    for (let i = first; i < end; i++) {
      const run = runs[i];
      const status = statusLabel(run.status);
      const number = String(i + 1);
      const prefix = compact ? '  ' : '  ' + status + ' | ';
      console.log(highlight(number, 'cyan') + prefix + shortGoal(run, width - number.length - prefix.length));
      const detail = compact ? status : localTime(run.at);
      const id = all.length > 1 ? plain(run.id).replace(/\s+/g, ' ').slice(-8) : '';
      const info = [detail, id].filter(Boolean).join(compact ? ' · ' : '   ·   ');
      if (info) console.log('   ' + (info.length + 3 <= width ? info : shortGoal({ goal: detail }, width - 3)));
    }
    if (warning) console.log(highlight(warning, 'yellow'));
    if (filtered && partial) console.log('Some saved paths were not searched.');
    const next = end < runs.length ? 'n = next, ' : '';
    const previous = first ? 'p = previous, ' : '';
    const options = `${next}${previous}0 = ${exit}`;
    const prompt = `Task number (${options}): `;
    if (prompt.length > width) console.log(options.replaceAll(', ', '\n'));
    const answer = (await ask(prompt.length <= width ? prompt : 'Task number: '))?.toLowerCase();
    if (!answer || answer === '0') return;
    if (answer.startsWith('/')) {
      const query = answer.slice(1).trim();
      runs = query ? all.filter(run => run.id.toLowerCase().includes(query) ||
        run.paths?.some(path => path.includes(query)) ||
        plain(run.goal || '').replace(/\s+/g, ' ').toLowerCase().includes(query)) : all;
      first = 0;
      continue;
    }
    if (next && answer === 'n') { first += pageSize; continue; }
    if (previous && answer === 'p') { first -= pageSize; continue; }
    const index = Number(answer) - 1;
    if (/^[1-9]\d*$/.test(answer) && index >= first && index < end) return runs[index];
    console.error('Choose a number shown on this page.');
  }
}

// Keep short reviews and redirected output uninterrupted. On a small
// terminal, wait before the full notes scroll the selection out of sight.
export async function showPickedTask(folder, state, files, compactWarning) {
  let refreshed = false;
  let details = taskPreview(state, files);
  const columns = stdout.columns || 80;
  if (stdout.isTTY && previewOverflows(details, columns, (stdout.rows || 24) - 4)) {
    console.log('\n' + taskOverview(state, files, columns));
    const warning = compactWarning?.();
    if (warning) console.log(highlight(warning, 'yellow'));
    if (await ask('Enter for details, 0 to cancel: ') !== '') return;
    if (state.kind === 'portable') {
      const cwd = checkedFolder(folder);
      // Portable saves are immutable. Never substitute new notes under the same ID.
      let current;
      try { current = new RunStore(cwd, state.id).load(); }
      catch { /* An archived or unreadable selection needs a fresh choice. */ }
      if (!isDeepStrictEqual(current, state)) {
        throw new Error('The selected save changed or is unavailable. Reopen the list and select a save again.');
      }
      files = inspectCheckpointFiles(cwd, state.checkpoint);
      details = taskPreview(state, files);
      refreshed = true;
    }
  }
  console.log(details);
  return { files, refreshed, details };
}
