import { createInterface } from 'node:readline/promises';
import { stdin, stdout } from 'node:process';
import { mkdtempSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { hash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { dirname, delimiter, join } from 'node:path';
import { spawn } from 'node:child_process';
import { main } from './cli.js';
import { listRuns } from './runs.js';
import { findCodex } from './environment.js';
import { RunStore } from './store.js';

async function ask(text) {
  const rl = createInterface({ input: stdin, output: stdout });
  try { return (await rl.question(text)).trim(); } finally { rl.close(); }
}
async function project() {
  const raw = (await ask('Project folder (paste its full path): ')).replace(/^"|"$/g, '');
  if (!raw) throw new Error('No project folder was provided.');
  const cwd = realpathSync(raw);
  if (!statSync(cwd).isDirectory()) throw new Error('Please select a folder.');
  return cwd;
}

async function showCheckpoint(cwd, id) {
  const status = ['status', '--cwd', cwd, '--run', id];
  await main([...status, '--summary']);
  console.log();
  await main([...status, '--files']);
}

async function showExample() {
  const cwd = mkdtempSync(join(tmpdir(), 'soft-landing-example-'));
  try {
    // Seed saved fingerprints directly. A normal checkpoint would also invoke Git.
    const store = new RunStore(cwd, 'example');
    store.save({
      id: store.id, status: 'paused', goal: 'Draft release notes.', lastTurnCheckpointSaved: true,
      tools: { review: { type: 'commandExecution', status: 'outcome-unknown', command: 'request a review' } },
      checkpoint: {
        at: new Date().toISOString(),
        completed: ['Saved the draft and outline.'],
        tests: ['Draft heading check passed.'],
        open: ['Finish the review.'],
        uncertain: ['The review request had no confirmation.'],
        nextStep: 'Check for an existing review before requesting another.',
        files: ['draft.md', 'outline.md'],
        actualState: { files: {
          'draft.md': { sha256: hash('sha256', '# Draft') },
          'outline.md': { sha256: hash('sha256', '# Outline') },
        } },
      },
    });
    writeFileSync(join(cwd, 'draft.md'), '# Edited draft');
    console.log('\nSimulated pause at 10% remaining. No account or model.');
    await showCheckpoint(cwd, store.id);
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
  await ask('\nPress Enter to return to the menu: ');
}

const labels = { paused: 'Paused', 'turn-completed': 'Turn completed', 'needs-attention': 'Needs attention', created: 'Prepared', blocked: 'Start blocked', unreadable: 'Cannot read saved state' };
console.log('\nSOFT LANDING - Graceful checkpoints for Codex tasks\nOnly tasks started through Soft Landing are managed.');
while (true) {
  console.log('\n1  Check setup\n2  Show quota (live, default settings)\n3  Start a new task\n4  View or resume a saved task\n5  Sign in with ChatGPT\n6  View a paused example (offline)\n0  Exit\n');
  const choice = await ask('Choose: ');
  if (choice === '0') { process.exitCode = 0; break; }
  process.exitCode = 0;
  try {
    if (choice === '1') await main(['doctor']);
    else if (choice === '2') await main(['limits']);
    else if (choice === '3') {
      const cwd = await project();
      const prompt = await ask('What should Codex do in this project? ');
      if (!prompt) throw new Error('Please enter a task.');
      const configPath = await ask('Configuration JSON file (full path, Enter for defaults): ');
      const config = configPath.replace(/^(["'])(.*)\1$/, '$2');
      console.log('This task uses your Codex quota and can edit project files.\nKeep this window open. Ctrl+C requests an orderly pause.');
      const args = ['start', '--cwd', cwd, '--prompt', prompt];
      if (config) args.push('--config', config);
      await main(args);
    } else if (choice === '4') {
      const cwd = await project();
      const runs = listRuns(cwd);
      if (!runs.length) { console.log('There are no Soft Landing tasks in this project yet.'); continue; }
      runs.forEach((r, i) => console.log(`${i + 1}  ${labels[r.status] || r.status} | ${(r.goal || r.error || r.id).replace(/[\r\n]/g, ' ').slice(0, 140)}`));
      const selected = Number(await ask('Task number (0 = back): '));
      if (selected === 0) continue;
      if (!Number.isInteger(selected) || !runs[selected - 1]) throw new Error('That number is not in the list.');
      const run = runs[selected - 1];
      console.log();
      await showCheckpoint(cwd, run.id);
      console.log();
      const action = (await ask('Resume this task now? (y/N, q = check live quota only): ')).toLowerCase();
      if (action === 'q') {
        await main(['limits', '--cwd', cwd, '--run', run.id]);
      } else if (action === 'y') {
        await main(['resume', '--cwd', cwd, '--run', run.id]);
      }
    } else if (choice === '5') {
      const code = await new Promise((resolve, reject) => {
        const env = { ...process.env };
        if (process.platform !== 'win32') env.PATH = dirname(process.execPath) + delimiter + (env.PATH || '');
        const child = spawn(findCodex(), ['login'], { stdio: 'inherit', windowsHide: true, env });
        child.on('error', reject); child.on('exit', resolve);
      });
      if (code !== 0) throw new Error('Sign-in did not complete. Please try again.');
      await main(['doctor']);
    } else if (choice === '6') await showExample();
    else console.log('Please choose a number from the menu.');
  } catch (error) { console.error(`\nNotice: ${error.message}`); }
}
