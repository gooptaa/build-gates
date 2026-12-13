// The typed defineConfig (ADR 0013): a config with groups type-checks, and a
// group member that is not an environment, a group in a group, and a group
// named like an environment are type errors. Shared by the RFC-001 check
// (the workspace's TypeScript) and the TypeScript 7 check.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

const valid = `import { defineConfig } from 'build-gates/config';

const config = defineConfig({
  environments: ['DEV', 'QA', 'E3-A', 'E3-B'],
  groups: { E3: ['E3-A', 'E3-B'], TEST: ['DEV', 'QA'] },
});
/** @type {readonly ['E3-A', 'E3-B']} */
export const members = config.groups.E3;
/** @type {string[]} */
const names = ['A', 'B'];
export const computed = defineConfig({ environments: names, groups: { G: names } });
export default config;
`;

// One error per line 4 to 6, in that order.
const invalid = `import { defineConfig } from 'build-gates/config';

const environments = /** @type {const} */ (['DEV', 'E3-A', 'E3-B']);
export const unknown = defineConfig({ environments, groups: { E3: ['E3-A', 'E3-C'] } });
export const nested = defineConfig({ environments, groups: { E3: ['E3-A'], ALL: ['DEV', 'E3'] } });
export const collision = defineConfig({ environments, groups: { DEV: ['E3-A'] } });
`;

const flags = ['--ignoreConfig', '--noEmit', '--strict', '--allowJs', '--checkJs', '--target', 'ES2022',
  '--module', 'nodenext', '--moduleResolution', 'nodenext'];

/** Type-check both configs in `root` with the tsc at `tsc`. Returns a summary. */
export async function verifyConfigTypes(root, tsc) {
  const check = file => spawnSync(process.execPath, [tsc, ...flags, file], { cwd: root, encoding: 'utf8' });
  await writeFile(join(root, 'groups-valid.mjs'), valid);
  await writeFile(join(root, 'groups-invalid.mjs'), invalid);
  try {
    const ok = check('groups-valid.mjs');
    assert.equal(ok.status, 0, ok.stdout + ok.stderr);
    const bad = check('groups-invalid.mjs');
    const errors = [...bad.stdout.matchAll(/^groups-invalid\.mjs\((\d+),\d+\): error (TS\d+)/gm)].map(([, line, code]) => [line, code]);
    assert.deepEqual(errors, [['4', 'TS2322'], ['5', 'TS2322'], ['6', 'TS2322']], bad.stdout + bad.stderr);
  } finally {
    await rm(join(root, 'groups-valid.mjs'));
    await rm(join(root, 'groups-invalid.mjs'));
  }
  return 'a config with groups type-checks; an unknown member, a group in a group, and a group named like an environment do not';
}
