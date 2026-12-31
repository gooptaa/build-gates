// Fail when the tested versions in docs/compatibility.md differ from the
// versions the checks install: the root package.json devDependencies (the
// newest hosts and every other tool), fixtures/consumer/hosts.json (the
// oldest hosts), and the TypeScript 7, Rollup 5, previous majors and tools
// checks' own package.json files, and Next.js's and the
// components check's. Also fail when an example's package.json pins a version other than
// the root's, so the examples users copy name what was tested, and when the
// READMEs or the setup guide state supported versions other than the peer
// ranges and engines.
//
// With --fix, rewrite the tables and pins to match instead, and fail only on
// what cannot be rewritten: a table row or example dependency this script
// does not know. The Dependabot workflow (.github/workflows/dependabot-docs.yml)
// runs it on every Dependabot pull request.
//
//   npm run test:docs
//   npm run test:docs -- --fix
import assert from 'node:assert/strict';
import { readFile, readdir, writeFile } from 'node:fs/promises';

const fix = process.argv.includes('--fix');
const url = path => new URL(`../${path}`, import.meta.url);
const read = async path => readFile(url(path), 'utf8');
const { devDependencies: newest } = JSON.parse(await read('package.json'));
const { oldest, oldestPrevious, earlierEsbuild } = JSON.parse(await read('fixtures/consumer/hosts.json'));
const { devDependencies: previous } = JSON.parse(await read('fixtures/consumer/previous/package.json'));
const { devDependencies: typescript7 } = JSON.parse(await read('fixtures/consumer/typescript7/package.json'));
const rollup5 = JSON.parse(await read('fixtures/consumer/rollup5/package.json'));
const docPath = 'docs/compatibility.md';
const lines = (await read(docPath)).split('\n');

/** The rows of the Markdown table whose header row starts with `header`, as { label, tested, index }. */
function table(header) {
  const start = lines.findIndex(line => line.startsWith(header));
  assert.ok(start >= 0, `${docPath} has no table starting with ${header}`);
  const rows = new Map();
  for (let index = start + 2; index < lines.length && lines[index].startsWith('|'); index += 1) {
    const cells = lines[index].slice(1, -1).split(/(?<!\\)\|/).map(cell => cell.trim());
    rows.set(cells[0], { tested: cells.at(-1), index });
  }
  return rows;
}

const both = name => [...new Set([oldest[name], newest[name]])].join(', ');
const withPrevious = name => `${oldestPrevious[name]}, ${previous[name]}, ${both(name)}`;
const hosts = {
  Webpack: `${oldest.webpack} with webpack-cli ${oldest['webpack-cli']}; ${newest.webpack} with webpack-cli ${newest['webpack-cli']}`,
  Rspack: `${oldest['@rspack/core']} with @rspack/cli ${oldest['@rspack/cli']}; ${newest['@rspack/core']} with @rspack/cli ${newest['@rspack/cli']}`,
  Rollup: `${oldest.rollup} with @rollup/plugin-node-resolve ${oldest['@rollup/plugin-node-resolve']}; ` +
    `${newest.rollup} with ${newest['@rollup/plugin-node-resolve']}; ` +
    `${rollup5.devDependencies.rollup} with ${newest['@rollup/plugin-node-resolve']}, on Node ${rollup5.engines.node.replace(/^>=/, '')} and later`,
  Vite: withPrevious('vite'),
  Vitest: both('vitest'),
  esbuild: [oldestPrevious.esbuild, ...earlierEsbuild, both('esbuild')].join(', '),
  Jest: `${oldestPrevious.jest}, ${previous.jest} with Babel ${previous['@babel/core']}; ${both('jest')}`,
  ESLint: both('eslint'),
};
const tools = {
  TypeScript: ['typescript'],
  'TypeScript 7, in its own consumer check': ['typescript7'],
  tslib: ['tslib'],
  // Babel releases its packages separately: @babel/preset-env can lag the others.
  '`@babel/core`': ['@babel/core'],
  '`@babel/preset-env`': ['@babel/preset-env'],
  '`@babel/preset-typescript`': ['@babel/preset-typescript'],
  '`@swc/core`': ['@swc/core'],
  '`@swc/jest`': ['@swc/jest'],
  '`ts-jest`': ['ts-jest'],
  '`ts-loader`': ['ts-loader'],
  '`@rollup/plugin-typescript`': ['@rollup/plugin-typescript'],
  '`@typescript-eslint/parser`': ['@typescript-eslint/parser'],
  Playwright: ['playwright'],
  pnpm: ['pnpm'],
  'Yarn (`@yarnpkg/cli-dist`)': ['@yarnpkg/cli-dist'],
  Bun: ['bun'],
  Nx: ['nx'],
  Turborepo: ['turbo'],
  '`@module-federation/runtime-tools`, for Rspack Module Federation': ['@module-federation/runtime-tools'],
  Rsbuild: ['@rsbuild/core'],
  Rslib: ['@rslib/core'],
  Rolldown: ['rolldown'],
  tsdown: ['tsdown'],
  tsup: ['tsup'],
  'Next.js, with React': ['next'],
  'Vue, with `@vitejs/plugin-vue`': ['vue'],
  'Svelte, with `@sveltejs/vite-plugin-svelte`': ['svelte'],
};
newest.typescript7 = typescript7.typescript;
for (const check of ['tools', 'next', 'components']) {
  Object.assign(newest, JSON.parse(await read(`fixtures/consumer/${check}/package.json`)).devDependencies);
}

const problems = [];
const fixed = [];
/** Compare one table row with the expected version text, and rewrite its last cell under --fix. */
function compare(rows, label, expected) {
  const row = rows.get(label);
  if (row?.tested === expected) return;
  if (fix && row) {
    lines[row.index] = lines[row.index].replace(/\|[^|]*\|$/, `| ${expected} |`);
    fixed.push(`${label}: ${row.tested} -> ${expected}`);
  } else {
    problems.push(`${label}: the table says "${row?.tested}", the checks install "${expected}"`);
  }
}

const hostRows = table('| | Supported | Tested |');
for (const [name, expected] of Object.entries(hosts)) compare(hostRows, name, expected);
const toolRows = table('| Tool | Tested |');
for (const [label, names] of Object.entries(tools)) {
  const versions = [...new Set(names.map(name => newest[name]))];
  if (versions.length === 1) compare(toolRows, label, versions[0]);
  else problems.push(`${names.join(', ')} should share one version: ${versions.join(', ')}`);
}
for (const label of toolRows.keys()) {
  if (!Object.hasOwn(tools, label)) problems.push(`${label}: not a tool this check knows; add it to scripts/check-docs-versions.mjs`);
}
if (fixed.length) await writeFile(url(docPath), lines.join('\n'));

for (const example of await readdir(url('examples/'))) {
  const path = `examples/${example}/package.json`;
  const original = await read(path).catch(() => '{}');
  const pkg = JSON.parse(original);
  let text = original;
  for (const [name, version] of Object.entries({ ...pkg.dependencies, ...pkg.devDependencies })) {
    // The starter installs the published package.
    if (version.startsWith('file:') || version === newest[name] || (name === 'build-gates' && version === 'beta')) continue;
    if (fix && newest[name]) {
      text = text.replace(`"${name}": "${version}"`, `"${name}": "${newest[name]}"`);
      fixed.push(`${path}: ${name} ${version} -> ${newest[name]}`);
    } else {
      problems.push(`${path}: ${name} is ${version}, the checks install ${newest[name] ?? 'nothing'}`);
    }
  }
  if (text !== original) await writeFile(url(path), text);
}

// The supported versions users read first, against the peer ranges and engines
// npm enforces (issue #144).
const { peerDependencies: peers, engines } = JSON.parse(await read('packages/build-gates/package.json'));
/** `^5.101.0` as "5.101 and later 5.x"; `^4.0.0 || ^5.0.0` as "4.x and 5.x"; `^0.28.0` as "0.28.x"; `^0.25.0 || … || ^0.28.0` as "0.25.x to 0.28.x". */
const inWords = range => (/^\^0\.\d+\.0 \|\| .*\^0\.\d+\.0$/.test(range)
  ? `${range.match(/0\.\d+/)[0]}.x to ${range.match(/0\.\d+(?=\.0$)/)[0]}.x` : range.split(' || ').map(part => {
  const [major, minor, patch] = part.slice(1).split('.');
  if (major === '0') return `0.${minor}.x`;
  if (minor === '0' && patch === '0') return `${major}.x`;
  return `${major}.${minor}${patch === '0' ? '' : `.${patch}`} and later ${major}.x`;
}).join(' and '));
const hostPeers = { Webpack: 'webpack', Rspack: '@rspack/core', Rollup: 'rollup', Vite: 'vite', Vitest: 'vitest', esbuild: 'esbuild', Jest: 'jest', ESLint: 'eslint' };
const readmes = { 'README.md': 1, 'packages/build-gates/README.md': 2 };
for (const [path, column] of Object.entries(readmes)) {
  const cells = (await read(path)).split('\n').filter(line => line.startsWith('| '))
    .map(line => line.slice(1, -1).split('|').map(cell => cell.trim()));
  const versions = name => {
    // The package's README has one row for both.
    if (path !== 'README.md' && /^Vite/.test(name)) {
      const both = cells.find(([label]) => label === 'Vite and Vitest')?.[column] ?? '';
      return both.split(', ').find(part => part.startsWith(`${name} `))?.slice(name.length + 1);
    }
    return cells.find(([label]) => label.replace(/ \(optional.*\)$/, '') === name)?.[column];
  };
  for (const [name, peer] of Object.entries(hostPeers)) {
    const [expected, stated] = [inWords(peers[peer]), versions(name)];
    if (stated !== expected && !stated?.startsWith(`${expected}, `)) {
      problems.push(`${path}: ${name} is "${stated}", but the peer range is "${expected}"`);
    }
  }
}
const setup = (await read('docs/guide/setup.md')).replace(/\s+/g, ' ');
for (const [name, peer] of Object.entries(hostPeers)) {
  if (!setup.includes(`${name} \`${peers[peer]}\``)) problems.push(`docs/guide/setup.md: does not say ${name} \`${peers[peer]}\``);
}
for (const [path, text] of [['docs/guide/setup.md', setup], ['packages/build-gates/README.md', await read('packages/build-gates/README.md')]]) {
  if (!text.includes(`Node \`${engines.node}\``)) problems.push(`${path}: does not say Node \`${engines.node}\``);
}

for (const line of fixed) console.log(`fixed ${line}`);
assert.deepEqual(problems, [], `${docPath}, a README, the setup guide or an example is out of date:\n${problems.join('\n')}` +
  (fix ? '' : '\nRun `npm run test:docs -- --fix` to update them.'));
console.log(`docs: ${docPath} names the tested versions of ${Object.keys(hosts).length} hosts and ${Object.keys(tools).length} tools; the examples pin them; the READMEs and setup guide state the peer ranges`);
