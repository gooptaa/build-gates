// Evidence for examples/groups (ADR 0013). Installs the packed package and
// Webpack into a copy of the example and builds it for each environment with
// the real webpack CLI, checking what each build keeps, prints, and records.
import assert from 'node:assert/strict';
import { readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { spec } from '../hosts.mjs';
import { assertMissing, cleanEnv, createRoot, prepareConsumer, resolutionError, runIn } from '../support.mjs';

const root = await createRoot('groups');
const run = runIn(root, cleanEnv());
const cli = join(root, 'node_modules/webpack-cli/bin/cli.js');
const bin = join(root, 'node_modules/.bin/build-gates');
let outputs = 0;

// What each target's build prints, and the text each must not contain: the
// branch the optimizer removed for it.
const expected = {
  DEV: { line: 'DEV: classic checkout, old search, test data', removed: ['new checkout', 'new search', 'live data'] },
  QA: { line: 'QA: classic checkout, new search, test data', removed: ['new checkout', 'old search', 'live data'] },
  'E3-A': { line: 'E3-A: new checkout, new search, live data', removed: ['classic checkout', 'old search', 'test data'] },
  'E3-B': { line: 'E3-B: new checkout, new search, live data', removed: ['classic checkout', 'old search', 'test data'] },
};

/** Run the webpack CLI into a fresh output directory and return it. */
function build({ target, config = 'webpack.config.js', fails } = {}) {
  const dir = join(root, 'out', String(outputs++));
  const args = [cli, '-c', config, '--output-path', dir];
  if (target) args.push('--env', `target=${target}`);
  run(args, { fails });
  return dir;
}

async function prepare() {
  await prepareConsumer({
    root, run, example: 'groups', files: ['src', 'build-gates.config.js', 'webpack.config.js'],
    packages: [spec('webpack'), spec('webpack-cli')],
  });
  // The example with the plugin removed; with a group that lists a name that
  // is not an environment; and with an entry that names neither.
  await writeFile(join(root, 'webpack.no-plugin.config.js'), [
    "import config from './webpack.config.js';",
    'export default env => ({ ...config(env), plugins: [] });',
  ].join('\n'));
  await writeFile(join(root, 'bad-groups.config.js'), [
    "export default { environments: ['DEV', 'QA', 'E3-A', 'E3-B'], groups: { TEST: ['DEV', 'QA', 'PROD'] } };",
  ].join('\n'));
  await writeFile(join(root, 'webpack.bad-groups.config.js'), [
    "import { BuildGatesPlugin } from 'build-gates/webpack';",
    "import config from './webpack.config.js';",
    "export default env => ({ ...config(env), plugins: [new BuildGatesPlugin({ target: env.target, config: 'bad-groups.config.js' })] });",
  ].join('\n'));
  await writeFile(join(root, 'src/typo.js'), [
    "import { env } from 'build-gates/compile-time';",
    "console.log(env('E4') ? 'E4' : 'other');",
  ].join('\n'));
  await writeFile(join(root, 'webpack.typo.config.js'), [
    "import config from './webpack.config.js';",
    "export default env => ({ ...config(env), entry: './src/typo.js' });",
  ].join('\n'));
}

async function verifyBuilds() {
  for (const [target, { line, removed }] of Object.entries(expected)) {
    const dir = build({ target });
    const code = await readFile(join(dir, 'main.cjs'), 'utf8');
    assert.ok(!code.includes('build-gates/compile-time'), `${target}: the compile-time import survived`);
    assert.doesNotMatch(code, /\benv\s*\(/, `${target}: an env() call survived`);
    for (const text of removed) assert.ok(!code.includes(text), `${target}: the bundle still has '${text}'`);
    assert.equal(run([join(dir, 'main.cjs')]).stdout, line);

    const manifestFile = join(dir, 'build-gates.json');
    const manifest = JSON.parse(await readFile(manifestFile, 'utf8'));
    assert.equal(manifest.target, target);
    assert.deepEqual(manifest.groups, { TEST: ['DEV', 'QA'], E3: ['E3-A', 'E3-B'] });
    run([bin, 'report', '--verify', manifestFile, '--target', target]);
    const other = target === 'E3-A' ? 'E3-B' : 'E3-A';
    run([bin, 'report', '--verify', manifestFile, '--target', other], { fails: /target/i });
  }
  console.log('groups example: DEV, QA, E3-A, and E3-B builds print their result, keep only their branches, and record the groups; report --verify rejects another target');
}

async function verifyFailures() {
  for (const { args, fails } of [
    { args: { target: 'E3' }, fails: /\[BG002\]/ },
    { args: {}, fails: /\[BG001\]/ },
    { args: { target: 'E3-A', config: 'webpack.no-plugin.config.js' }, fails: resolutionError },
    { args: { target: 'QA', config: 'webpack.bad-groups.config.js' }, fails: /\[BG003\]/ },
    { args: { target: 'QA', config: 'webpack.typo.config.js' }, fails: /\[BG102\]/ },
  ]) {
    await assertMissing(join(build({ ...args, fails }), 'main.cjs'));
  }
  console.log('groups example: a group as the target (BG002), no target (BG001), the plugin removed, a group member that is not an environment (BG003), and env(\'E4\') (BG102) failed without output');

  const { output } = run([bin, 'validate', '--all-targets', 'src/checkout.js', 'src/index.js']);
  for (const target of Object.keys(expected)) assert.match(output, new RegExp(target), output);
  assert.doesNotMatch(output, /\bTEST\b|\bE3\b(?!-)/, output);
  console.log('groups example: validate --all-targets checked the four environments, not the groups');
}

try {
  await prepare();
  await verifyBuilds();
  await verifyFailures();
} finally {
  await rm(root, { recursive: true, force: true });
}
