import { mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { validateConfig, windowDefaults } from './config.js';
import { LimitMonitor } from './limits.js';
import { assess } from './plugin-quota.js';
import { checkpointTools } from './portable.js';
import { inspectCheckpointFiles, RunStore } from './store.js';
import { taskPreview } from './terminal.js';

// Feed synthetic readings to the plugin's decision logic without contacting
// an account, starting a model or loading a local profile.
function check(monitor, remaining, expected) {
  const rateLimits = { primary: { windowDurationMins: 300, usedPercent: 100 - remaining } };
  const decision = assess(monitor.ingest({ rateLimits }, Date.now(), true));
  if (decision.level !== expected) throw new Error('The offline quota example could not reproduce the expected decision.');
  return decision.window.remaining;
}

export function offlineExample() {
  const cwd = mkdtempSync(join(tmpdir(), 'soft-landing-example-'));
  try {
    const draft = join(cwd, 'draft.md');
    const outline = join(cwd, 'outline.md');
    const receipt = join(cwd, 'receipt.json');
    writeFileSync(draft, 'Release notes v2.3');
    writeFileSync(outline, 'Upgrade steps');
    const monitor = new LimitMonitor(validateConfig());
    const warning = check(monitor, windowDefaults.fiveHour.warningRemaining, 'warning');
    const save = checkpointTools(cwd).call('save_checkpoint', {
      goal: 'Draft release notes.', completed: ['Saved draft and outline.'],
      uncertain: ['Review request'], nextStep: 'Request a review.',
      files: ['draft.md', 'outline.md', 'receipt.json'],
    });
    const { id } = JSON.parse(save);

    // The local service queued the review but its reply never reached the agent.
    writeFileSync(receipt, JSON.stringify({ number: 42, version: 'v2.3', status: 'queued' }));
    const pause = check(monitor, windowDefaults.fiveHour.handoffRemaining, 'pause');
    writeFileSync(draft, 'Release notes v2.4');
    unlinkSync(outline);
    // Use the same portable record and file checks the offline picker sees.
    const run = new RunStore(cwd, id).load();
    const preview = taskPreview(run, inspectCheckpointFiles(cwd, run.checkpoint));
    const version = readFileSync(draft, 'utf8').split(' ').at(-1);
    const queued = JSON.parse(readFileSync(receipt, 'utf8'));
    return {
      warning, pause, preview,
      result: [
        `Simulated receipt #${queued.number} · Review ${queued.status}.`,
        `It covers ${queued.version}. The draft is now ${version}.`,
        "Don't resend. That risks a duplicate.",
        `Check whether to update #${queued.number} for ${version}.`,
        'Find out why outline.md is missing.',
      ].join('\n'),
    };
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
}
