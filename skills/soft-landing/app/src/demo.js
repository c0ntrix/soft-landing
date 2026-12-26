import { mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { checkpointTools } from './portable.js';
import { taskPreview } from './terminal.js';

// Quota and the interrupted command are simulated. Both file observations go
// through the same local save and review operations that agents use.
export function offlineExample() {
  const cwd = mkdtempSync(join(tmpdir(), 'soft-landing-example-'));
  try {
    const draft = join(cwd, 'draft.md');
    const outline = join(cwd, 'outline.md');
    const receipt = join(cwd, 'receipt.json');
    writeFileSync(draft, 'Release notes v2.3');
    writeFileSync(outline, 'Upgrade steps');
    const save = checkpointTools(cwd).call('save_checkpoint', {
      goal: 'Draft release notes.', completed: ['Saved draft and outline.'],
      nextStep: 'Request a review.', files: ['draft.md', 'outline.md', 'receipt.json'],
    });
    const { id } = JSON.parse(save);

    // The local service queued the review but its reply never reached the agent.
    writeFileSync(receipt, JSON.stringify({ number: 42, version: 'v2.3', status: 'queued' }));
    writeFileSync(draft, 'Release notes v2.4');
    unlinkSync(outline);
    const { checkpoint, files } = JSON.parse(checkpointTools(cwd).call('review_checkpoint', { id }));
    const preview = taskPreview({
      id, status: 'paused', goal: checkpoint.goal, lastTurnCheckpointSaved: true, checkpoint,
      tools: { review: { type: 'commandExecution', status: 'outcome-unknown', command: 'Review request' } },
    }, files);
    const queued = JSON.parse(readFileSync(receipt, 'utf8'));
    return {
      preview,
      result: [
        `Simulated receipt #${queued.number} · Review ${queued.status}.`,
        `It covers ${queued.version}. The draft is now v2.4.`,
        `Check #${queued.number} before requesting again.`,
      ].join('\n'),
    };
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
}
