// Rollup 5 (issue #101). Rollup 5 requires Node 22.22.0, above the Node 22
// floor Build Gates supports, so the workspace and the newest host set stay
// on Rollup 4, and this check runs the Rollup consumer check
// (fixtures/consumer/rollup/check.mjs) against the Rollup 5 version in this
// directory's package.json, installed into the consumer. It runs with the
// newest host set, on each Node release that satisfies Rollup 5's engines,
// and says so when it skips.
import { spawnSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

import { hostSetName } from '../hosts.mjs';

const here = new URL('.', import.meta.url);
const { devDependencies, engines } = JSON.parse(await readFile(new URL('package.json', here), 'utf8'));
const version = devDependencies.rollup;
const floor = engines.node.match(/^>=(\d+)\.(\d+)\.(\d+)$/);
if (!floor) throw new Error(`fixtures/consumer/rollup5/package.json: engines.node must be >=x.y.z, not ${engines.node}`);

const newer = (a, b) => {
  for (let index = 0; index < 3; index += 1) {
    if (a[index] !== b[index]) return a[index] > b[index];
  }
  return true;
};
const node = process.versions.node.split('.').map(Number);

if (hostSetName !== 'newest') {
  console.log(`rollup ${version}: skipped with the ${hostSetName} hosts; it runs with the newest`);
} else if (!newer(node, floor.slice(1).map(Number))) {
  console.log(`rollup ${version}: skipped on Node ${process.versions.node}; Rollup 5 requires Node ${engines.node}`);
} else {
  console.log(`rollup ${version}: the Rollup check, with Rollup ${version} installed in the consumer`);
  const result = spawnSync(process.execPath, [fileURLToPath(new URL('../rollup/check.mjs', here))], {
    stdio: 'inherit',
    env: { ...process.env, BUILD_GATES_ROLLUP: version },
  });
  if (result.error) throw result.error;
  process.exitCode = result.status ?? 1;
}
