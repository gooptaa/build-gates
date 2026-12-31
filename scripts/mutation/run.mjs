// Mutation tests for the parts of the core that must not be wrong (issue #167):
// Stryker changes one thing in the code at a time, and a change that no test
// notices survives. Runs weekly in its own workflow, as it takes minutes.
//
//   npm run test:mutation                  every module below
//   npm run test:mutation -- outputs.js    one
//
// It fails when more changes survive than `survivors` allows. Look at the new
// ones it lists. Most often they need a test. Raise the number only for a change
// that makes no difference, such as one that turns off a shortcut.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { appendFile, cp, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { availableParallelism, tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const compiler = ['compile.test.js', 'component-view.test.js', 'compile-rules.test.js', 'compile-properties.test.js', 'config.test.js'];
const manifests = ['manifest.test.js', 'outputs.test.js'];
/** Each module, the tests that are about it, and how many changes may survive. */
const modules = {
  'target.js': { tests: ['target.test.js', 'config.test.js'], survivors: 1 },
  'provenance.js': { tests: ['provenance.test.js', ...manifests], survivors: 11 },
  'compile.js': { tests: compiler, survivors: 65 },
  // A few depend on the clock, so this leaves room for them.
  'outputs.js': { tests: [...manifests, 'outputs-model.test.js', 'outputs-clock.test.js'], survivors: 115 },
};
// The random tests run for each change, so they do fewer rounds than in npm test.
const env = { ...process.env, PROPERTY_RUNS: '60', PROPERTY_MODULES: '20', MODEL_RUNS: '100' };

const selected = process.argv.length > 2 ? process.argv.slice(2) : Object.keys(modules);
for (const name of selected) assert.ok(modules[name], `${name} is not one of ${Object.keys(modules).join(', ')}`);

const core = fileURLToPath(new URL('../../packages/core/', import.meta.url));
const root = await realpath(await mkdtemp(join(tmpdir(), 'build-gates-mutation-')));
const node = (args, options) => spawnSync(process.execPath, args, { cwd: root, env, encoding: 'utf8', maxBuffer: 1e8, ...options });
const npm = process.env.npm_execpath;
assert.ok(npm, 'run this with npm run test:mutation');

const lines = [];
const report = line => {
  lines.push(line);
  console.log(line);
};
let failed = false;
try {
  for (const path of ['src', 'test', 'package.json']) await cp(join(core, path), join(root, path), { recursive: true });
  const { devDependencies } = JSON.parse(await readFile(new URL('package.json', import.meta.url), 'utf8'));
  const install = node([npm, 'install', '--save-dev', '--ignore-scripts', '--no-audit', '--no-fund', '--loglevel=error',
    ...Object.entries(devDependencies).map(([name, version]) => `${name}@${version}`)]);
  assert.equal(install.status, 0, install.stdout + install.stderr);

  for (const name of selected) {
    const { tests, survivors } = modules[name];
    const file = join(root, `${name}.json`);
    await writeFile(join(root, 'stryker.config.json'), JSON.stringify({
      mutate: [`src/${name}`],
      testRunner: 'tap',
      tap: { testFiles: tests.map(test => `test/${test}`), nodeArgs: ['--test-reporter=tap'], forceBail: true },
      coverageAnalysis: 'perTest', ignoreStatic: true, timeoutMS: 20_000,
      // Each test process starts others, so more than this overloads the machine.
      concurrency: Math.max(1, Math.floor(availableParallelism() / 3)),
      // The wording of messages, which the stability policy leaves open.
      mutator: { excludedMutations: ['StringLiteral', 'ObjectLiteral'] },
      reporters: ['json'], jsonReporter: { fileName: file },
    }));
    const { status, stdout, stderr } = node([join(root, 'node_modules/@stryker-mutator/core/bin/stryker.js'), 'run']);
    assert.equal(status, 0, `${name}: ${stdout}${stderr}`);
    const [{ source, mutants }] = Object.values(JSON.parse(await readFile(file, 'utf8')).files);
    const text = source.split('\n');
    const alive = mutants.filter(mutant => mutant.status === 'Survived' || mutant.status === 'NoCoverage');
    const tested = mutants.filter(mutant => mutant.status !== 'Ignored').length;
    report(`${name}: ${alive.length} of ${tested} changes survived; ${survivors} may.`);
    assert.ok(tested > 50, `${name}: Stryker made only ${tested} changes`);
    if (alive.length <= survivors) {
      if (alive.length < survivors) report(`  Lower its number in scripts/mutation/run.mjs to ${alive.length}.`);
      continue;
    }
    failed = true;
    for (const { location: { start }, replacement, status: how } of alive.sort((a, b) => a.location.start.line - b.location.start.line)) {
      report(`  ${name}:${start.line}:${start.column} ${how === 'NoCoverage' ? '(never run) ' : ''}${text[start.line - 1].trim().slice(0, 110)}\n      -> ${(replacement ?? '').replace(/\s+/g, ' ').slice(0, 90)}`);
    }
  }
} finally {
  await rm(root, { recursive: true, force: true });
  if (process.env.GITHUB_STEP_SUMMARY) await appendFile(process.env.GITHUB_STEP_SUMMARY, `\`\`\`\n${lines.join('\n')}\n\`\`\`\n`);
}
if (failed) process.exitCode = 1;
