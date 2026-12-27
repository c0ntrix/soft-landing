import test from 'node:test';
import assert from 'node:assert/strict';
import { parseAgentMessage } from '#app/checkpoints.js';

const start = '<soft-landing-checkpoint>', end = '</soft-landing-checkpoint>';
const block = value => start + JSON.stringify(value) + end;
const checkpoint = { goal: 'Review', completed: [], files: ['draft.md'], tests: ['Read it'], open: [], uncertain: [], nextStep: 'Check the title' };

test('checkpoint boundaries respect escaped quotes, backslashes and literal tags in JSON strings', () => {
  const value = { ...checkpoint, tests: [
    'Tested "' + end + '" in a command', 'A slash \\', start + '{', block(checkpoint),
    'A quoted filename "draft" in C:\\notes\\' + end,
  ] };
  const result = parseAgentMessage('Before\n' + block(value) + '\nAfter');
  assert.deepEqual(result, { text: 'Before\n\nAfter', blocks: [{ checkpoint: value }] });
});

test('independent checkpoint failures stay in order and do not swallow the next save', () => {
  const next = { ...checkpoint, nextStep: 'Verified' };
  for (const broken of ['unfinished', '{"goal":"cut off', '{"files": [']) {
    const result = parseAgentMessage(block(checkpoint) + block({}) + start + broken + block(next));
    assert.equal(result.text, '');
    assert.deepEqual(result.blocks, [
      { checkpoint }, { error: 'Progress note lacks goal' },
      { error: 'Progress note lacks a closing tag' }, { checkpoint: next },
    ]);
  }
});

test('a later duplicate key cannot remove a warning from a managed save', () => {
  const damaged = block(checkpoint).replace('"uncertain":[]', '"uncerta\\u0069n":["private"],"uncertain":[]');
  const result = parseAgentMessage(damaged + block(checkpoint));
  assert.deepEqual(result.blocks, [{ error: 'Progress note must include each field only once' }, { checkpoint }]);
});

test('invalid checkpoint fields and JSON produce a notice without echoing private text', () => {
  for (const text of [null, start + 'private text' + end, block({}), block({ ...checkpoint, files: [null] }),
    block({ ...checkpoint, goal: ' ' }), block({ ...checkpoint, tests: {} })]) {
    const result = parseAgentMessage(text);
    assert.equal(result.blocks.length, 1);
    assert.match(result.blocks[0].error, /^Progress note/);
    assert.doesNotMatch(JSON.stringify(result), /private text/);
  }
  assert.deepEqual(parseAgentMessage('ordinary message'), { text: 'ordinary message', blocks: [] });
});
