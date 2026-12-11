// Fail when the tested versions in docs/compatibility.md differ from the
// versions the checks install: the root package.json devDependencies (the
// newest hosts and every other tool), fixtures/consumer/hosts.json (the
// oldest hosts), and the TypeScript 7 check's own package.json. Also fail
// when an example's package.json pins a version other than the root's, so
// the examples users copy name what was tested. A Dependabot bump fails
// this, and only this, until the docs and examples are updated (issue #31).
//
//   npm run test:docs
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';

const read = async path => readFile(new URL(`../${path}`, import.meta.url), 'utf8');
const { devDependencies: newest } = JSON.parse(await read('package.json'));
const { oldest } = JSON.parse(await read('fixtures/consumer/hosts.json'));
const { devDependencies: typescript7 } = JSON.parse(await read('fixtures/consumer/typescript7/package.json'));
const doc = await read('docs/compatibility.md');

/** The rows of the Markdown table whose header row starts with `header`, keyed by first cell. */
function table(header) {
  const lines = doc.split('\n');
  const start = lines.findIndex(line => line.startsWith(header));
  assert.ok(start >= 0, `docs/compatibility.md has no table starting with ${header}`);
  const rows = new Map();
  for (const line of lines.slice(start + 2)) {
    if (!line.startsWith('|')) break;
    const cells = line.slice(1, -1).split(/(?<!\\)\|/).map(cell => cell.trim());
    rows.set(cells[0], cells.at(-1));
  }
  return rows;
}

const both = name => [...new Set([oldest[name], newest[name]])].join(', ');
const hosts = {
  Webpack: `${oldest.webpack} with webpack-cli ${oldest['webpack-cli']}; ${newest.webpack} with webpack-cli ${newest['webpack-cli']}`,
  Rollup: `${oldest.rollup} with @rollup/plugin-node-resolve ${oldest['@rollup/plugin-node-resolve']}; ` +
    `${newest.rollup} with ${newest['@rollup/plugin-node-resolve']}`,
  Vite: both('vite'),
  Vitest: both('vitest'),
  esbuild: both('esbuild'),
  Jest: both('jest'),
  ESLint: both('eslint'),
};
const tools = {
  TypeScript: ['typescript'],
  'TypeScript 7, in its own consumer check': ['typescript7'],
  tslib: ['tslib'],
  'Babel (`@babel/core`, `@babel/preset-env`, `@babel/preset-typescript`)': ['@babel/core', '@babel/preset-env', '@babel/preset-typescript'],
  '`@swc/core`': ['@swc/core'],
  '`@swc/jest`': ['@swc/jest'],
  '`ts-loader`': ['ts-loader'],
  '`@rollup/plugin-typescript`': ['@rollup/plugin-typescript'],
  '`@typescript-eslint/parser`': ['@typescript-eslint/parser'],
  Playwright: ['playwright'],
  pnpm: ['pnpm'],
  Nx: ['nx'],
};

newest.typescript7 = typescript7.typescript;
const problems = [];
const hostRows = table('| | Supported | Tested |');
for (const [name, expected] of Object.entries(hosts)) {
  const actual = hostRows.get(name);
  if (actual !== expected) problems.push(`${name}: the table says "${actual}", the checks install "${expected}"`);
}
const toolRows = table('| Tool | Tested |');
for (const [label, names] of Object.entries(tools)) {
  const versions = [...new Set(names.map(name => newest[name]))];
  assert.equal(versions.length, 1, `${names.join(', ')} should share one version: ${versions.join(', ')}`);
  const actual = toolRows.get(label);
  if (actual !== versions[0]) problems.push(`${label}: the table says "${actual}", the checks install "${versions[0]}"`);
}
for (const label of toolRows.keys()) {
  if (!Object.hasOwn(tools, label)) problems.push(`${label}: not a tool this check knows; add it to scripts/check-docs-versions.mjs`);
}
for (const example of await readdir(new URL('../examples/', import.meta.url))) {
  const pkg = JSON.parse(await read(`examples/${example}/package.json`).catch(() => '{}'));
  for (const [name, version] of Object.entries({ ...pkg.dependencies, ...pkg.devDependencies })) {
    if (version.startsWith('file:')) continue;
    if (version !== newest[name]) {
      problems.push(`examples/${example}/package.json: ${name} is ${version}, the checks install ${newest[name] ?? 'nothing'}`);
    }
  }
}
assert.deepEqual(problems, [], `docs/compatibility.md or an example is out of date:\n${problems.join('\n')}`);
console.log(`docs: docs/compatibility.md names the tested versions of ${Object.keys(hosts).length} hosts and ${Object.keys(tools).length} tools; the examples pin them`);
