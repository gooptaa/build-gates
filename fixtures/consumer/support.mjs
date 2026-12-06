// Helpers for checks that install the packed build-gates into a copy of an
// example outside the workspace.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cp, mkdtemp, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { TraceMap, originalPositionFor, sourceContentFor } from '@jridgewell/trace-mapping';

import { buildPackage } from '../../scripts/build-package.mjs';

import { assertHostVersions, hostNames } from './hosts.mjs';

export const repo = fileURLToPath(new URL('../../', import.meta.url));
export const allNames = ['E0', 'E1', 'E2', 'E3'];
export const resolutionError = /(?=.*build-gates)(?=.*compile-time)(?=.*(?:resolv|find|export|missing|external))/i;

export const configSource = names => [
  "import { defineConfig } from 'build-gates/config';",
  `export default defineConfig({ environments: ${JSON.stringify(names)} });`,
].join('\n');

/** The developer's shell must not choose targets for the checks. */
export function cleanEnv() {
  delete process.env.BUILD_GATES_TARGET;
  const env = { ...process.env };
  return env;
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

/**
 * Pack build-gates, copy the example's files into `root`, and install the
 * tarball there with a fresh package.json, plus any `packages` the example's
 * config imports.
 */
export async function prepareConsumer({ root, run, example, files, expectPacked = [], packages = [] }) {
  await buildPackage();
  const packageDir = join(root, 'package');
  await cp(join(repo, 'packages/build-gates'), packageDir, { recursive: true });
  await cp(join(repo, 'LICENSE'), join(packageDir, 'LICENSE'));
  const npm = process.env.npm_execpath;
  assert.ok(npm, 'Run this check through npm run');
  const packed = JSON.parse(run([npm, 'pack', './package', '--ignore-scripts', '--json']).stdout);
  const packedFiles = packed[0].files.map(({ path }) => path);
  for (const file of ['vendor/core/src/compile.js', 'LICENSE', ...expectPacked]) {
    assert.ok(packedFiles.includes(file), `packed build-gates is missing ${file}`);
  }
  await rm(packageDir, { recursive: true });

  for (const name of files) {
    await cp(join(repo, 'examples', example, name), join(root, name), { recursive: true });
  }
  await writeFile(join(root, 'package.json'), JSON.stringify({
    name: `build-gates-${example}-consumer`, private: true, type: 'module',
  }));
  // --engine-strict: every package, build-gates and its dependencies included,
  // must declare support for this Node, not only run on it.
  run([npm, 'install', `./${packed[0].filename}`, ...packages, '--prefer-offline', '--ignore-scripts',
    '--no-audit', '--no-fund', '--no-package-lock', '--engine-strict']);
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
