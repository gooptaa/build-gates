// Check a release tag against the repository and choose its npm dist-tag
// (ADR 0011). The release workflow runs this before packing.
//
//   node scripts/release-version.mjs v0.1.0-alpha.0   prints: alpha
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

const repo = fileURLToPath(new URL('../', import.meta.url));
const readJson = async relative => JSON.parse(await readFile(`${repo}${relative}`, 'utf8'));

// Releases are MAJOR.MINOR.PATCH, optionally with an alpha, beta, or rc
// prerelease: 0.1.0-alpha.0, 0.1.0-beta.2, 0.1.0-rc.1, 0.1.0.
const versionPattern = /^(\d+)\.(\d+)\.(\d+)(?:-(alpha|beta|rc)\.(\d+))?$/;

/** The npm dist-tag for a version: the prerelease channel, or latest. */
export function distTag(version) {
  const match = versionPattern.exec(version);
  assert.ok(match, `${version} is not a release version such as 0.1.0 or 0.1.0-alpha.0`);
  return match[4] ?? 'latest';
}

export async function checkRelease(tag) {
  const pkg = await readJson('packages/build-gates/package.json');
  const core = await readJson('packages/core/package.json');
  assert.equal(tag, `v${pkg.version}`, `the tag ${tag} does not match build-gates ${pkg.version}`);
  assert.equal(core.version, pkg.version, `packages/core is ${core.version}, not ${pkg.version}`);
  assert.ok(!pkg.private, 'packages/build-gates is private');
  const changelog = await readFile(`${repo}CHANGELOG.md`, 'utf8');
  assert.ok(changelog.includes(`\n## ${pkg.version}`), `CHANGELOG.md has no "## ${pkg.version}" section`);
  return distTag(pkg.version);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  console.log(await checkRelease(process.argv[2]));
}
