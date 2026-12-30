// The host versions the checks run against. BUILD_GATES_HOSTS=oldest selects
// the oldest supported versions in hosts.json; the default, newest, is the
// root package.json. `node scripts/install-hosts.mjs oldest` installs them.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const repo = fileURLToPath(new URL('../../', import.meta.url));
const readJson = file => JSON.parse(readFileSync(file, 'utf8'));
const { devDependencies } = readJson(join(repo, 'package.json'));
const { oldest } = readJson(fileURLToPath(new URL('./hosts.json', import.meta.url)));

/** The hosts whose versions vary between sets. */
export const hostNames = Object.keys(oldest);

/**
 * The hosts the workspace itself runs, and so installs and checks. Only the
 * ESLint consumer check runs ESLint, in its own install: ESLint 9.0.0 in the
 * shared workspace hoists ajv 6, which Webpack's ajv-keywords then resolves
 * in place of the ajv 8 it needs.
 */
export const workspaceHostNames = hostNames.filter(name => name !== 'eslint');

export const hostSets = {
  newest: Object.fromEntries(hostNames.map(name => [name, devDependencies[name]])),
  oldest,
};

export const hostSetName = process.env.BUILD_GATES_HOSTS ?? 'newest';
assert.ok(Object.hasOwn(hostSets, hostSetName),
  `BUILD_GATES_HOSTS must be one of ${Object.keys(hostSets).join(', ')}`);

/**
 * Versions to use instead, of hosts or tools, for the consumers a check
 * installs: the previous majors check (fixtures/consumer/previous) sets them.
 */
const overrides = JSON.parse(process.env.BUILD_GATES_HOST_VERSIONS ?? '{}');
export const isOverridden = name => Object.hasOwn(overrides, name);

/** The selected host versions. */
export const hosts = { ...hostSets[hostSetName],
  ...Object.fromEntries(Object.entries(overrides).filter(([name]) => hostNames.includes(name))) };

/** An install spec, such as vite@8.4.1, for a host in the selected set. */
export const spec = name => {
  assert.ok(hosts[name], `${name} is not a host`);
  return `${name}@${hosts[name]}`;
};

/**
 * An install spec for another tool the checks use, such as typescript@6.0.3,
 * at its version in the root package.json, so one bump covers the workspace
 * and every consumer.
 */
export const toolSpec = name => {
  assert.ok(devDependencies[name], `${name} is not in the root devDependencies`);
  assert.ok(!hostNames.includes(name), `${name} is a host: use spec()`);
  return `${name}@${overrides[name] ?? devDependencies[name]}`;
};

/**
 * The minimum age, in days, of any version a check installs. A version
 * published moments earlier can be listed before the registry serves its
 * tarball, so an install that picks it fails with E404. Pinned hosts and
 * tools are older: Dependabot waits three days before proposing a release.
 */
export const minimumReleaseAgeDays = 1;

/**
 * npm's `--before` for that age. npm 11.21 has `--min-release-age`, but the
 * npm of the older supported Node releases has only `--before`.
 */
export const releaseAgeArg = `--before=${new Date(Date.now() - minimumReleaseAgeDays * 86_400_000).toISOString()}`;

/** The version of a package installed where `dir` resolves it. */
export function installedVersion(name, dir) {
  const paths = createRequire(join(dir, 'package.json')).resolve.paths(name) ?? [];
  for (const base of paths) {
    try {
      return readJson(join(base, name, 'package.json')).version;
    } catch {
      // Not in this node_modules.
    }
  }
  return undefined;
}

/**
 * Import a host from the consumer at `root` when its version is overridden, and
 * from the workspace otherwise.
 */
export const importHost = (name, root) => (isOverridden(name)
  ? import(pathToFileURL(importEntry(name, root)).href) : import(name));

/** The file that `import` resolves a package's main entry to; require() can resolve another. */
function importEntry(name, root) {
  const dir = join(root, 'node_modules', name);
  const { exports, module, main } = readJson(join(dir, 'package.json'));
  const pick = entry => (entry === undefined || typeof entry === 'string' ? entry : pick(entry.import ?? entry.default));
  return join(dir, pick(exports?.['.'] ?? exports) ?? module ?? main);
}

/** Fail unless each named host resolves from `dir` at the selected version. */
export function assertHostVersions(names, dir) {
  for (const name of names) {
    assert.equal(installedVersion(name, dir), hosts[name],
      `${name} in ${dir} is not the ${hostSetName} version; run node scripts/install-hosts.mjs ${hostSetName}`);
  }
}
