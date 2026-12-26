import { stdout } from 'node:process';
import { checkedFolder } from './inputs.js';
import { ask } from './menu-input.js';
import { listRuns, taskHeading } from './runs.js';
import { RunStore } from './store.js';
import { highlight, localTime, plain, shortGoal, statusLabel } from './terminal.js';

export async function pickTask(folder, { exit = 'back', onEmpty } = {}) {
  const runs = listRuns(folder.cwd, { select: taskHeading });
  if (!runs.length) {
    console.log('No tasks in this project yet.');
    onEmpty?.();
    return;
  }
  const selected = await chooseTask(runs, exit);
  if (!selected) return;
  // Recheck the selected folder and reload the record after the user chose it.
  return new RunStore(checkedFolder(folder), selected.id).load();
}

async function chooseTask(runs, exit) {
  const damaged = runs.some(run => run.status === 'unreadable');
  // Leave room for the wrapped range, navigation keys and warning on small screens.
  const reserved = ((stdout.columns || 80) <= 40 ? 8 : 6) + (damaged ? 2 : 0);
  const pageSize = Math.max(2, Math.min(8, Math.floor(((stdout.rows || 24) - reserved) / 2)));
  let first = 0;
  while (true) {
    const width = (stdout.columns || 80) - 1;
    const compact = width < 40;
    const end = Math.min(first + pageSize, runs.length);
    const range = runs.length > pageSize ? `${first + 1}–${end} of ${runs.length}` : '';
    const heading = ['Saved tasks', 'Most recent first', range].filter(Boolean).join('   ·   ');
    const brief = ['Saved tasks', range].filter(Boolean).join(compact ? '\n' : '   ·   ');
    console.log('\n' + highlight(heading.length <= width ? heading : brief) + '\n');
    for (let i = first; i < end; i++) {
      const run = runs[i];
      const status = statusLabel(run.status);
      const number = String(i + 1);
      const prefix = compact ? '  ' : '  ' + status + ' | ';
      console.log(highlight(number, 'cyan') + prefix + shortGoal(run, width - number.length - prefix.length));
      const detail = compact ? status : localTime(run.at);
      const id = runs.length > 1 ? plain(run.id).replace(/\s+/g, ' ').slice(-8) : '';
      const info = [detail, id].filter(Boolean).join(compact ? ' · ' : '   ·   ');
      if (info) console.log('   ' + (info.length + 3 <= width ? info : shortGoal({ goal: detail }, width - 3)));
    }
    if (damaged) console.log(highlight('An unreadable save may be newer.', 'yellow'));
    const next = end < runs.length ? 'n = next, ' : '';
    const previous = first ? 'p = previous, ' : '';
    const options = `${next}${previous}0 = ${exit}`;
    const prompt = `Task number (${options}): `;
    if (prompt.length > width) console.log(options.replaceAll(', ', '\n'));
    const answer = (await ask(prompt.length <= width ? prompt : 'Task number: '))?.toLowerCase();
    if (!answer || answer === '0') return;
    if (next && answer === 'n') { first += pageSize; continue; }
    if (previous && answer === 'p') { first -= pageSize; continue; }
    const index = Number(answer) - 1;
    if (/^[1-9]\d*$/.test(answer) && index >= first && index < end) return runs[index];
    console.error('Choose a number shown on this page.');
  }
}
