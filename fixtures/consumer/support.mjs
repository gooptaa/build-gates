// Helpers for checks that install the packed build-gates into a copy of an
// example outside the workspace.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cp, mkdtemp, readFile, realpath, rename, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { TraceMap, originalPositionFor, sourceContentFor } from '@jridgewell/trace-mapping';

import { checkPackedFiles, packPackage } from '../../scripts/pack-package.mjs';

import { assertHostVersions, hostNames, releaseAgeArg } from './hosts.mjs';

export const repo = fileURLToPath(new URL('../../', import.meta.url));
export const allNames = ['E0', 'E1', 'E2', 'E3'];
export const resolutionError = /(?=.*build-gates)(?=.*compile-time)(?=.*(?:resolv|find|export|missing|external))/i;

export const configSource = (names, groups) => [
  "import { defineConfig } from 'build-gates/config';",
  `export default defineConfig({ environments: ${JSON.stringify(names)}${groups ? `, groups: ${JSON.stringify(groups)}` : ''} });`,
].join('\n');

/** The developer's shell must not choose targets for the checks. */
export function cleanEnv() {
  // Also the variables an outer build-gates test passes, which outrank options.
  for (const name of ['BUILD_GATES_TARGET', 'BUILD_GATES_CLI_TARGET', 'BUILD_GATES_CLI_CONFIG']) delete process.env[name];
  const env = { ...process.env };
  return env;
}

let replacements = 0;

/**
 * Replace a file's contents in one step: write a sibling and rename it over
 * the file. A watcher that reads the file while writeFile has truncated it
 * would otherwise see it empty and rebuild with that. Each call has its own
 * temporary file, so two replacements that overlap cannot rename each
 * other's.
 */
export async function replaceFile(path, text) {
  const temporary = join(dirname(path), `.${basename(path)}.${process.pid}.${replacements++}.tmp`);
  await writeFile(temporary, text);
  await rename(temporary, path);
}

/**
 * Run a watch session's `steps` in order, one per completed build. Call
 * `next(result)` from the host's build callback. A build that completes while
 * a step is running waits for that step, so a step's edits never overlap the
 * next step's; builds after the last step, or after a failure, are ignored.
 * `done` resolves after the last step and rejects with the first failure, or
 * with the error passed to `fail`, such as a timeout. Await `idle()` before
 * cleaning up, so no step is still editing files when cleanup does.
 */
export function watchSteps(steps) {
  let step = 0;
  let failed = false;
  let queue = Promise.resolve();
  let settle;
  const done = new Promise((resolve, reject) => { settle = { resolve, reject }; });
  // A failure before the session awaits `done`, such as a timeout while the
  // host starts, must not be an unhandled rejection; awaiting it still throws.
  done.catch(() => {});
  const fail = error => {
    if (!failed) settle.reject(error);
    failed = true;
  };
  return {
    done,
    fail,
    get step() { return step; },
    next(result) {
      queue = queue.then(async () => {
        if (failed || step >= steps.length) return;
        await steps[step++](result);
        if (step === steps.length) settle.resolve();
      }).catch(fail);
    },
    idle: () => queue,
  };
}

export async function createRoot(name) {
  return realpath(await mkdtemp(join(tmpdir(), `build-gates-${name}-`)));
}

export function runIn(root, baseEnv) {
  return function run(args, { env = {}, fails } = {}) {
    const result = spawnSync(process.execPath, args, {
      cwd: root, encoding: 'utf8', env: { ...baseEnv, ...env }, timeout: 60_000,
    });
    assert.ifError(result.error);
    const output = result.stdout + result.stderr;
    if (fails) {
      assert.ok(Number.isInteger(result.status) && result.status > 0, output);
      assert.match(output, fails);
    } else {
      assert.equal(result.status, 0, output);
    }
    return { output, stdout: result.stdout.trim() };
  };
}

const packageUnderTest = process.env.BUILD_GATES_PACKAGE;
const registryIntegrity = new Map();

/**
 * Put the build-gates tarball to install into `root` and return its file
 * name. By default the workspace is packed as it would be published. With
 * BUILD_GATES_PACKAGE, the check installs that instead: a tarball path, such
 * as the release candidate, or a registry spec, such as
 * build-gates@0.1.0-alpha.0. `npm pack` fetches a registry spec, so the check
 * installs exactly the published bytes, and its integrity is compared with
 * the registry's.
 */
export async function packageTarball(root, run) {
  const npm = process.env.npm_execpath;
  assert.ok(npm, 'Run this check through npm run');
  if (!packageUnderTest) return (await packPackage(root)).filename;
  const local = /\.tgz$/.test(packageUnderTest);
  const spec = local ? resolve(repo, packageUnderTest) : packageUnderTest;
  const [packed] = JSON.parse(run([npm, 'pack', spec, '--json', '--prefer-online']).stdout);
  await checkPackedFiles(packed.files.map(({ path }) => path));
  if (!local) {
    if (!registryIntegrity.has(spec)) {
      registryIntegrity.set(spec, run([npm, 'view', spec, 'dist.integrity']).stdout);
    }
    assert.equal(packed.integrity, registryIntegrity.get(spec), `${spec} differs from the registry's tarball`);
  }
  return packed.filename;
}

/**
 * Pack build-gates, copy the example's files into `root`, and install the
 * tarball there with a fresh package.json, plus any `packages` the example's
 * config imports. `from` is the directory to copy from, by default the
 * example's. A host in `packages` must resolve at its version in the selected
 * host set; `pinned` packages are installed at a version the check chooses,
 * such as the Rollup 5 check's Rollup, and the check asserts it.
 */
export async function prepareConsumer({
  root, run, example, files, packages = [], pinned = [], from = join(repo, 'examples', example),
}) {
  const npm = process.env.npm_execpath;
  const tarball = await packageTarball(root, run);

  for (const name of files) {
    await cp(join(from, name), join(root, name), { recursive: true });
  }
  await writeFile(join(root, 'package.json'), JSON.stringify({
    name: `build-gates-${example}-consumer`, private: true, type: 'module',
  }));
  // --engine-strict: every package, build-gates and its dependencies included,
  // must declare support for this Node, not only run on it. No --prefer-offline:
  // a stale cached packument misses versions that a newer dependency requires.
  // releaseAgeArg skips versions too new to be installable everywhere yet.
  run([npm, 'install', `./${tarball}`, ...packages, ...pinned, '--ignore-scripts',
    '--no-audit', '--no-fund', '--no-package-lock', '--engine-strict', releaseAgeArg]);
  // The consumer resolves each host it installed at the selected version.
  const installed = packages.map(item => item.slice(0, item.lastIndexOf('@')));
  assertHostVersions(installed.filter(name => hostNames.includes(name)), root);
}

export async function assertMissing(path) {
  await assert.rejects(() => stat(path), { code: 'ENOENT' }, `${path} was emitted`);
}

/** Check a bundle's source for compile-time leftovers and the optimizer's branch removal. */
export async function verifySource(code, target) {
  assert.ok(!code.includes('build-gates/compile-time'), 'compile-time import survived');
  assert.doesNotMatch(code, /\benv\s*\(/);
  // Optimizer behavior, reported separately from compiler correctness.
  assert.ok(!code.includes(target === 'E3' ? 'classic checkout' : 'new checkout'),
    'the optimizer kept the unselected branch');
}

/**
 * The group cache case (ADR 0013): the examples' checkout.js gated on a group
 * `NEW` instead of `E3`. With `groupConfig(['E3'])` an E3 build has the new
 * checkout; after `groupConfig(['E2'])`, the same target must not. A cache
 * that ignored group membership would return the first result.
 */
export const groupedCheckout = source => {
  const grouped = source.replace("env('E3')", "env('NEW')");
  assert.notEqual(grouped, source, "checkout.js has no env('E3') to group");
  return grouped;
};
export const groupConfig = members => configSource(allNames, { NEW: members });

/**
 * Issue #67: the same config, but the NEW group's members come from
 * ./groups.js, which `groupsModule` writes. A watch session must rebuild when
 * only groups.js changes.
 */
export const importingGroupConfig = () => [
  "import { defineConfig } from 'build-gates/config';",
  "import { members } from './groups.js';",
  `export default defineConfig({ environments: ${JSON.stringify(allNames)}, groups: { NEW: members } });`,
].join('\n');
export const groupsModule = members => `export const members = ${JSON.stringify(members)};\n`;

export const expectedOutput = target =>
  `${target}: ${target === 'E3' ? 'new checkout' : 'classic checkout'}`;

function position(text, pattern) {
  const index = text.search(pattern);
  assert.ok(index >= 0, String(pattern));
  const lines = text.slice(0, index).split('\n');
  return { line: lines.length, column: lines.at(-1).length };
}

/**
 * Trace generated tokens back through a source map. Each pair is a pattern in
 * the generated code and the matching pattern in the original source.
 */
export async function verifyMapping({ code, map, original, pairs, sourcePattern = /(?:^|\/)checkout\.js$/ }) {
  const trace = new TraceMap(map);
  const source = await readFile(original, 'utf8');
  for (const [generated, expected] of pairs) {
    const mapped = originalPositionFor(trace, position(code, generated));
    assert.match(mapped.source ?? '', sourcePattern, String(generated));
    assert.deepEqual({ line: mapped.line, column: mapped.column }, position(source, expected),
      String(generated));
    assert.equal(sourceContentFor(trace, mapped.source), source,
      'the map does not carry the original source');
  }
}
