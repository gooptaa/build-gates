// The previous majors of Vite and Jest, and the earlier 0.x lines of esbuild,
// which are breaking releases too (issue #153). The workspace and the
// host sets have the current ones, so this check runs the consumer checks
// again with the previous major installed into each consumer: the newest
// releases, in this directory's package.json, with the newest host set, and
// the oldest, in ../hosts.json, with the oldest set. Jest 29's babel-jest
// needs Babel 7, so its check uses that toolchain.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, readFile, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { hostSetName } from '../hosts.mjs';
import { packageTarball, runIn } from '../support.mjs';

const { devDependencies } = JSON.parse(await readFile(new URL('package.json', import.meta.url), 'utf8'));
const { oldestPrevious, earlierEsbuild } = JSON.parse(await readFile(new URL('../hosts.json', import.meta.url), 'utf8'));
const oldest = hostSetName === 'oldest';
const { vite, jest, esbuild: _esbuild, ...babel } = { ...devDependencies, ...(oldest && oldestPrevious) };
// No package.json can list three versions of one package, and these lines should
// get no more releases, so hosts.json has them.
const esbuilds = oldest ? [oldestPrevious.esbuild] : earlierEsbuild;

const checks = [
  { name: 'vite', versions: { vite } },
  { name: 'vitest', versions: { vite } },
  { name: 'contract', versions: { vite }, env: { CONTRACT_ONLY: 'vite' } },
  { name: 'jest', versions: { jest, ...babel } },
  ...esbuilds.flatMap(esbuild => [
    { name: 'esbuild', versions: { esbuild } },
    { name: 'contract', versions: { esbuild }, env: { CONTRACT_ONLY: 'esbuild' } },
  ]),
];

const root = await realpath(await mkdtemp(join(tmpdir(), 'build-gates-previous-')));
try {
  // One tarball for all of them. Each installs into its own directory, so they
  // can run at the same time, four at once.
  const tarball = process.env.BUILD_GATES_PACKAGE ?? join(root, await packageTarball(root, runIn(root, process.env)));
  const run = ({ name, versions, env }) => new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [fileURLToPath(new URL(`../${name}/check.mjs`, import.meta.url))], {
      env: { ...process.env, ...env, BUILD_GATES_PACKAGE: tarball, BUILD_GATES_HOST_VERSIONS: JSON.stringify(versions) },
    });
    let output = '';
    for (const stream of [child.stdout, child.stderr]) stream.setEncoding('utf8').on('data', text => { output += text; });
    child.on('error', reject);
    child.on('close', status => resolve({ name, versions, status, output }));
  });
  const results = [];
  const queue = [...checks.entries()];
  await Promise.all(Array.from({ length: 4 }, async () => {
    for (let next = queue.shift(); next; next = queue.shift()) results[next[0]] = await run(next[1]);
  }));
  for (const { name, versions, status, output } of results) {
    const hosts = Object.entries(versions).map(([host, version]) => `${host}@${version}`).join(', ');
    console.log(`previous majors: the ${name} check with ${hosts}: ${status === 0 ? 'passed' : `failed (${status})`}\n${output.trimEnd()}`);
  }
  assert.deepEqual(results.filter(({ status }) => status !== 0).map(({ name }) => name), []);
} finally {
  await rm(root, { recursive: true, force: true });
}
