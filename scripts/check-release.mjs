// Runs the release workflow's own steps on every change (ADR 0011), since
// the workflow itself only runs when a version tag is pushed: the tag and
// version check, and packing into a directory that does not exist yet,
// twice, to the same bytes.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { access, mkdtemp, readFile, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';

import { packPackage } from './pack-package.mjs';
import { checkRelease, distTag } from './release-version.mjs';

const { version } = JSON.parse(await readFile(new URL('../packages/build-gates/package.json', import.meta.url), 'utf8'));

// The tag for the current version passes; any other tag fails.
assert.equal(await checkRelease(`v${version}`), distTag(version));
await assert.rejects(checkRelease(`v${version}.1`), /does not match/);
await assert.rejects(checkRelease(version), /does not match/);
assert.equal(distTag('0.1.0-alpha.0'), 'alpha');
assert.equal(distTag('0.1.0-beta.2'), 'beta');
assert.equal(distTag('0.1.0-rc.1'), 'rc');
assert.equal(distTag('0.1.0'), 'latest');
for (const invalid of ['0.1', '0.1.0-next.1', '0.1.0-alpha', 'v0.1.0']) {
  assert.throws(() => distTag(invalid), /is not a release version/, invalid);
}

const root = await realpath(await mkdtemp(join(tmpdir(), 'build-gates-release-')));
try {
  const digest = async file => `sha512-${createHash('sha512').update(await readFile(file)).digest('base64')}`;
  // The workflow packs into a directory the runner has not created.
  const first = await packPackage(join(root, 'first', 'package'));
  const second = await packPackage(join(root, 'second', 'package'));
  assert.equal(first.filename, `build-gates-${version}.tgz`);
  // The registry's dist.integrity is this digest of the uploaded file.
  assert.equal(await digest(first.tarball), first.integrity);
  // The published README links to its own version's docs, at paths that exist.
  const unpacked = spawnSync('tar', ['-xzOf', basename(first.tarball), 'package/README.md'], {
    // By name: GNU tar reads the colon in a Windows path as a host name.
    cwd: dirname(first.tarball), encoding: 'utf8',
  });
  assert.equal(unpacked.status, 0, unpacked.stderr);
  const links = [...unpacked.stdout.matchAll(/github\.com\/gooptaa\/build-gates\/blob\/([^/]+)\/([^)#\s]+)/g)];
  assert.ok(links.length > 0, 'the packed README has no links to the docs');
  for (const [link, ref, path] of links) {
    assert.equal(ref, `v${version}`, `${link} does not name this version's tag`);
    await access(new URL(`../${path}`, import.meta.url));
  }
  assert.equal(await digest(second.tarball), first.integrity, 'packing the same sources gave different bytes');
} finally {
  await rm(root, { recursive: true, force: true });
}
console.log(`release: v${version} publishes to ${distTag(version)}; the tarball packs reproducibly with the expected files`);
