import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { checkAssets, releaseTag, publish } from '../scripts/publish-beta.js';

const sha = 'a'.repeat(40), other = 'b'.repeat(40);
const version = '0.4.0-beta.10', tag = 'v' + version;
const manual = { GITHUB_EVENT_NAME: 'workflow_dispatch', GITHUB_REF: 'refs/heads/main',
  GITHUB_SHA: sha, PUBLISH_BETA: 'true', EXPECTED_SHA: sha };
const push = { GITHUB_EVENT_NAME: 'push', GITHUB_REF: 'refs/tags/' + tag, GITHUB_SHA: sha };

test('only a matching tag push or explicitly pinned main dispatch can publish', () => {
  assert.equal(releaseTag(manual, sha, version), tag);
  assert.equal(releaseTag(push, sha, version), tag);
  for (const change of [{ PUBLISH_BETA: '' }, { PUBLISH_BETA: 'false' }, { EXPECTED_SHA: '' },
    { EXPECTED_SHA: sha.toUpperCase() }, { EXPECTED_SHA: other }, { EXPECTED_SHA: sha.slice(0, 7) }, { GITHUB_SHA: other },
    { GITHUB_REF: 'refs/heads/Main' }, { GITHUB_REF: push.GITHUB_REF },
    { GITHUB_EVENT_NAME: 'pull_request' }, { GITHUB_EVENT_NAME: 'push' }]) {
    assert.throws(() => releaseTag({ ...manual, ...change }, sha, version));
  }
  assert.throws(() => releaseTag(push, sha, '0.4.0-beta.11'));
  for (const bad of ['0.4.0', '0.4.0-beta.01', '0.4.0-beta.10;echo']) {
    assert.throws(() => releaseTag(manual, sha, bad));
  }
});

test('release requires exactly the five expected archives and matching checksum files', t => {
  const root = mkdtempSync(join(tmpdir(), 'release test '));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const hash = createHash('sha256').update('example').digest('hex');
  let file;
  for (const platform of ['windows-x64', 'macos-arm64', 'macos-x64']) {
    mkdirSync(join(root, platform));
    for (const kind of platform === 'windows-x64' ? [platform, 'skill', 'source'] : [platform]) {
      const name = 'soft-landing-' + version + '-' + kind + '.zip';
      file = join(root, platform, name);
      writeFileSync(file, 'example');
      writeFileSync(file + '.sha256', hash + '  ' + name + '\n');
    }
  }
  assert.equal(checkAssets(root, version).length, 10);
  const extra = join(root, 'windows-x64', 'unexpected.zip');
  writeFileSync(extra, 'extra');
  assert.throws(() => checkAssets(root, version));
  rmSync(extra);
  writeFileSync(file, 'changed');
  assert.throws(() => checkAssets(root, version));
  rmSync(file);
  assert.throws(() => checkAssets(root, version));
});

// No git writes or GitHub calls. Exercise the exact CLI argument sequence.
function github({ releases = [[]], matches = [], moveAt, collision, target = sha, remoteObject } = {}) {
  const writes = [];
  let reads = 0;
  const commit = { type: 'commit', sha: target };
  const annotated = { type: 'tag', sha: other };
  const ref = { ref: push.GITHUB_REF, object: annotated };
  function gh(command, path, ...args) {
    if (command === 'release') {
      writes.push([command, path, ...args]);
      return;
    }
    assert.equal(command, 'api');
    const route = path.replace('repos/{owner}/{repo}/', '');
    if (route === 'releases?per_page=100') {
      assert.deepEqual(args, ['--paginate', '--slurp']);
      return JSON.stringify(releases);
    }
    if (route === 'git/matching-refs/tags/' + tag) return JSON.stringify(matches);
    if (route === 'git/ref/heads/main') return JSON.stringify({ object: { sha: ++reads === moveAt ? other : sha } });
    if (route === 'git/tags') {
      writes.push(route);
      assert.ok(args.includes('object=' + sha) && args.includes('tag=' + tag));
      return JSON.stringify({ sha: other, object: { type: 'commit', sha } });
    }
    if (route === 'git/refs') {
      writes.push(route);
      assert.deepEqual(args, ['-f', 'ref=' + ref.ref, '-f', 'sha=' + other]);
      if (collision) throw new Error('Reference already exists');
      return JSON.stringify(ref);
    }
    if (route === 'git/ref/tags/' + tag) return JSON.stringify({ ...ref, object: remoteObject ?? annotated });
    if (route === 'git/tags/' + (remoteObject ?? annotated).sha) return JSON.stringify({ object: commit });
    throw new Error('Unexpected operation ' + route);
  }
  return { gh, writes };
}

test('dispatch creates only the pinned tag, tag pushes reuse it, both verify before release', () => {
  for (const [manual, remoteObject] of [[true], [false], [false, { type: 'commit', sha }]]) {
    const { gh, writes } = github({ remoteObject });
    publish(gh, tag, sha, manual, ['file.zip', 'file.zip.sha256']);
    assert.deepEqual(writes, [...(manual ? ['git/tags', 'git/refs'] : []),
      ['release', 'create', tag, 'file.zip', 'file.zip.sha256', '--verify-tag', '--target', sha, '--prerelease',
        '--title', 'Soft Landing ' + tag, '--notes-file', 'docs/RELEASE-NOTES.md']]);
  }
});

test('ambiguous replies, drafts, existing tags, races and unexpected targets stop publication', () => {
  for (const options of [{ releases: [] }, { releases: [[{ tag_name: 'older' }], [{ tag_name: tag, draft: true }]] },
    { matches: [{ ref: push.GITHUB_REF }] }, { moveAt: 1 }, { moveAt: 2 }, { moveAt: 3 },
    { collision: true }, { target: other }]) {
    const { gh, writes } = github(options);
    assert.throws(() => publish(gh, tag, sha, true, []));
    assert.deepEqual(writes, options.moveAt === 2 ? ['git/tags'] :
      options.moveAt === 3 || options.collision || options.target ? ['git/tags', 'git/refs'] : []);
  }
});

test('dispatch rejects a lightweight replacement pointing to the tested commit', () => {
  const { gh, writes } = github({ remoteObject: { type: 'commit', sha } });
  assert.throws(() => publish(gh, tag, sha, true, []), /Expected the newly created annotated tag/);
  assert.deepEqual(writes, ['git/tags', 'git/refs']);
});

test('dispatch rejects a different annotated tag pointing to the tested commit', () => {
  const { gh, writes } = github({ remoteObject: { type: 'tag', sha: 'c'.repeat(40) } });
  assert.throws(() => publish(gh, tag, sha, true, []), /Remote tag object changed/);
  assert.deepEqual(writes, ['git/tags', 'git/refs']);
});
