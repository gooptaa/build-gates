// The names env() accepts in TypeScript (issue #145): any string until a
// project registers its config, then only that config's environments and
// groups. Shared by the RFC-001 check (the workspace's TypeScript) and the
// TypeScript 7 check.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

const define = "import { defineConfig } from 'build-gates/config';\n";
const sources = {
  'build-gates.config.js': `${define}export default defineConfig({ environments: ['E2', 'E3'], groups: { ALL: ['E2', 'E3'] } });\n`,
  'other.config.js': `${define}export default defineConfig({ environments: ['E2', 'E9'] });\n`,
  'common.config.cjs': "const { defineConfig } = require('build-gates/config');\n"
    + "module.exports = defineConfig({ environments: ['E2', 'E3'], groups: { ALL: ['E2', 'E3'] } });\n",
  'plain.config.js': "export default { environments: ['E2', 'E3'] };\n",
  'use.ts': [
    "import { env } from 'build-gates/compile-time';",
    "export const names = env('E2', 'E3');",
    "export const group = env('ALL');",
    "export const typo = env('E33');",
    "export const second = env('E2', 'E9');",
    '',
  ].join('\n'),
};
const register = (imports, members) =>
  `${imports}\ndeclare module 'build-gates/compile-time' {\n  interface Register { ${members} }\n}\n`;
const one = register("import type config from './build-gates.config.js';", 'config: typeof config');
const js = ['--allowJs'];

/** Each registration, tsc's extra flags, and the lines of use.ts it rejects. */
const cases = [
  ['no registration', 'export {};\n', [], []],
  ['the config', one, js, [4, 5]],
  ['the config, with bundler resolution', one, [...js, '--module', 'esnext', '--moduleResolution', 'bundler'], [4, 5]],
  ['a CommonJS config', register("import type config from './common.config.cjs';", 'config: typeof config'), js, [4, 5]],
  ['two configs', register("import type a from './build-gates.config.js';\nimport type b from './other.config.js';",
    'shop: typeof a; admin: typeof b'), js, [4]],
  ['names written out', register('export {};', "config: { environments: ['E2', 'E3']; groups: { ALL: ['E2', 'E3'] } }"), [], [4, 5]],
  // Without defineConfig the names are only strings, so nothing is checked.
  ['a config without defineConfig', register("import type config from './plain.config.js';", 'config: typeof config'), js, []],
];
const flags = ['--ignoreConfig', '--noEmit', '--strict', '--target', 'ES2022', '--module', 'nodenext', '--moduleResolution', 'nodenext'];

/** Type-check each registration in a directory of `root` with the tsc at `tsc`. Returns a summary. */
export async function verifyEnvTypes(root, tsc) {
  const dir = join(root, 'env-types');
  await mkdir(dir);
  try {
    for (const [name, text] of Object.entries(sources)) await writeFile(join(dir, name), text);
    const check = extra => spawnSync(process.execPath, [tsc, ...flags, ...extra, 'use.ts', 'register.ts'], { cwd: dir, encoding: 'utf8' });
    for (const [name, text, extra, rejected] of cases) {
      await writeFile(join(dir, 'register.ts'), text);
      const { stdout, stderr } = check(extra);
      const errors = [...stdout.matchAll(/^(\S+)\((\d+),\d+\): error (TS\d+)/gm)].map(([, file, line, code]) => `${file}:${line} ${code}`);
      assert.deepEqual(errors, rejected.map(line => `use.ts:${line} TS2345`), `${name}: ${stdout}${stderr}`);
    }
    // Without allowJs, TypeScript says that it cannot read the config.
    await writeFile(join(dir, 'register.ts'), one);
    assert.match(check([]).stdout, /^register\.ts\(1,\d+\): error TS7016/m);
  } finally {
    await rm(dir, { recursive: true });
  }
  return `env() takes any string until a config is registered, then only the names in it: ${cases.slice(1).map(([name]) => name).join(', ')}`;
}
