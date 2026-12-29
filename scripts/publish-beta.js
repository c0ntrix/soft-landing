// Only the release job calls this script. Keep dispatch inputs out of shell source.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { lstatSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

export function releaseTag(env, head, version) {
  assert.match(head, /^[0-9a-f]{40}$/);
  assert.equal(env.GITHUB_SHA, head, 'Checkout differs from workflow SHA');
  assert.match(version, /^(?:0|[1-9]\d*)(?:\.(?:0|[1-9]\d*)){2}-beta\.(?:0|[1-9]\d*)$/);
  const tag = 'v' + version;
  if (env.GITHUB_EVENT_NAME === 'workflow_dispatch') {
    assert.equal(env.GITHUB_REF, 'refs/heads/main');
    assert.equal(env.PUBLISH_BETA, 'true');
    assert.equal(env.EXPECTED_SHA, head, 'Enter the exact reviewed main SHA');
  } else {
    assert.equal(env.GITHUB_EVENT_NAME, 'push');
    assert.equal(env.GITHUB_REF, 'refs/tags/' + tag);
  }
  return tag;
}

export function checkAssets(root, version) {
  const platforms = ['macos-arm64', 'macos-x64', 'windows-x64'];
  assert.deepEqual(readdirSync(root).sort(), platforms);
  const assets = [];
  for (const platform of platforms) {
    const dir = join(root, platform);
    assert.ok(lstatSync(dir).isDirectory());
    const kinds = platform === 'windows-x64' ? [platform, 'source', 'skill'] : [platform];
    const names = kinds.map(kind => 'soft-landing-' + version + '-' + kind + '.zip');
    assert.deepEqual(readdirSync(dir).sort(), names.flatMap(n => [n, n + '.sha256']).sort());
    for (const name of names) {
      const zip = join(dir, name), checksum = zip + '.sha256';
      assert.ok(lstatSync(zip).isFile() && lstatSync(zip).size && lstatSync(checksum).isFile());
      const hash = createHash('sha256').update(readFileSync(zip)).digest('hex');
      assert.equal(readFileSync(checksum, 'utf8'), hash + '  ' + name + '\n');
      assets.push(zip, checksum);
    }
  }
  return assets;
}

export function publish(gh, tag, head, manual, assets) {
  const api = (path, ...args) => JSON.parse(gh('api', 'repos/{owner}/{repo}/' + path, ...args));
  const checkMain = () => assert.equal(api('git/ref/heads/main').object.sha, head, 'main has moved');
  const ref = 'refs/tags/' + tag;
  // Include drafts and older pages. API failures must never count as absence.
  const pages = api('releases?per_page=100', '--paginate', '--slurp');
  assert.ok(Array.isArray(pages) && pages.length && pages.every(Array.isArray));
  for (const release of pages.flat()) {
    assert.equal(typeof release.tag_name, 'string');
    assert.notEqual(release.tag_name, tag, 'Release or draft already exists');
  }
  let createdTagSha;
  if (manual) {
    const matches = api('git/matching-refs/tags/' + tag);
    assert.ok(Array.isArray(matches) && matches.every(r => typeof r.ref === 'string' && r.ref !== ref),
      'Tag already exists');
    checkMain();
    // Create only. A concurrent tag creation must fail, never move the ref.
    const object = api('git/tags', '-f', 'tag=' + tag, '-f', 'message=Soft Landing ' + tag,
      '-f', 'object=' + head, '-f', 'type=commit');
    assert.match(object.sha, /^[0-9a-f]{40}$/);
    assert.equal(object.object.sha, head);
    createdTagSha = object.sha;
    checkMain();
    api('git/refs', '-f', 'ref=' + ref, '-f', 'sha=' + object.sha);
  }
  const remote = api('git/ref/tags/' + tag);
  assert.equal(remote.ref, ref);
  if (manual) {
    assert.equal(remote.object.type, 'tag', 'Expected the newly created annotated tag');
    assert.equal(remote.object.sha, createdTagSha, 'Remote tag object changed');
  }
  const target = remote.object.type === 'tag' ? api('git/tags/' + remote.object.sha).object : remote.object;
  assert.equal(target.type, 'commit');
  assert.equal(target.sha, head, 'Remote tag differs from tested commit');
  if (manual) checkMain();
  gh('release', 'create', tag, ...assets, '--verify-tag', '--target', head, '--prerelease',
    '--title', 'Soft Landing ' + tag, '--notes-file', 'docs/RELEASE-NOTES.md');
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const head = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
  const { version } = JSON.parse(readFileSync('package.json'));
  const tag = releaseTag(process.env, head, version);
  const assets = checkAssets('release-assets', version);
  if (process.argv[2] === 'publish') {
    const gh = (...args) => execFileSync('gh', args, { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 });
    publish(gh, tag, head, process.env.GITHUB_EVENT_NAME === 'workflow_dispatch', assets);
  } else assert.equal(process.argv[2], 'check');
}
