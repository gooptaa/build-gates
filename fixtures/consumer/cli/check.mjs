// Production evidence for the build-gates command (DX-001). Installs the
// packed package into a copy of examples/vite and runs the installed bin:
// validate, test across targets with Vitest as the host, report, doctor, and
// scan of Vite builds with and without Build Gates.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { delimiter, join } from 'node:path';
import { pathToFileURL } from 'node:url';

import { hosts, spec, toolSpec } from '../hosts.mjs';
import { allNames, cleanEnv, configSource, createRoot, installedBin, prepareConsumer, runIn, removeRoot, installTeamLibrary } from '../support.mjs';

const baseEnv = { ...cleanEnv(), NO_COLOR: '1' };
delete baseEnv.FORCE_COLOR;
const root = await createRoot('cli');
const run = runIn(root, baseEnv);
let bin;
let vitest;

async function prepare() {
  await prepareConsumer({
    root, run, example: 'vite',
    files: ['src', 'index.html', 'build-gates.config.js', 'vite.config.js'],
    packages: [spec('vite'), spec('vitest'), toolSpec('typescript')],
  });
  // The installed bin link, as npx and npm scripts run it.
  bin = installedBin(root);
  vitest = join(root, 'node_modules/vitest/vitest.mjs');
  // Mentions the specifier only in a comment, so it does not use Build Gates.
  await writeFile(join(root, 'src/notes.js'), '// See build-gates/compile-time.\nexport const notes = 1;\n');
  // Dependencies are not scanned.
  await mkdir(join(root, 'node_modules/stray'), { recursive: true });
  await writeFile(join(root, 'node_modules/stray/index.js'),
    "import { env } from 'build-gates/compile-time';\nexport const x = env('nope');\n");
}

const cli = (args, { target, fails, env = {} } = {}) =>
  run([bin, ...args], { env: { ...(target && { BUILD_GATES_TARGET: target }), ...env }, fails }).output;

const usageError = /Run build-gates --help for usage/;
const typescript = toolSpec('typescript').split('@')[1].replaceAll('.', '\\.');

/**
 * An old Node that lacks an API the CLI imports gets one clear message, not
 * only the missing export (#143). CI has no such Node, so make this one
 * report an old version and hide the export.
 */
async function verifyOldNode() {
  const preload = join(root, 'old-node.mjs');
  await writeFile(preload, `import { registerHooks } from 'node:module';
if (process.argv.includes('--old')) Object.defineProperty(process, 'versions', { value: { ...process.versions, node: '20.12.1' } });
registerHooks({ resolve: (specifier, context, next) => (specifier === 'node:zlib' && context.parentURL.endsWith('/zstd.js')
  ? { url: 'data:text/javascript,', shortCircuit: true } : next(specifier, context)) });
`);
  const command = ['--import', pathToFileURL(preload).href, bin, 'validate'];
  const { output, status } = run([...command, '--old'], { fails: /zstdDecompressSync/ });
  assert.equal(status, 2);
  assert.match(output, /This is Node 20\.12\.1, which Build Gates does not support\. Use Node \^22\.18\.0/);
  assert.doesNotMatch(output, /^\s+at /m, 'no stack trace');
  // On a supported Node, a failure to load is not blamed on the version.
  assert.doesNotMatch(run(command, { fails: /zstdDecompressSync/ }).output, /does not support/);
  await rm(preload);
  console.log('cli: on an unsupported Node that cannot load it, the CLI names the version and the supported ones');
}

async function verifyValidate() {
  // The installed package's version, whichever package is under test.
  const { version } = JSON.parse(await readFile(join(root, 'node_modules/build-gates/package.json'), 'utf8'));
  assert.equal(cli(['--version']).trim(), version);
  assert.match(cli(['validate', '--all-targets']),
    /Targets: E0, E1, E2, E3\.\nThe 1 module that uses build-gates\/compile-time compiles for E0, E1, E2, E3\./);
  assert.match(cli(['validate'], { target: 'E3' }), /Targets: E3\./);
  assert.match(cli(['validate', '--target', 'E2'], { target: 'E3' }), /Targets: E2\./);

  // No target, an unknown target, and a wrongly cased target fail.
  cli(['validate'], { fails: /\[BG001\]/ });
  cli(['validate', '--target', 'E9'], { fails: /\[BG002\]/ });
  cli(['validate'], { target: 'e3', fails: /\[BG002\]/ });

  // A module with an unknown environment fails for every target, with its
  // position; a path that excludes it passes.
  await writeFile(join(root, 'src/bad.ts'),
    "import { env } from 'build-gates/compile-time';\n\nexport const on: boolean = env('E9');\n");
  try {
    const output = cli(['validate', '--all-targets'], { fails: /\[BG102\]/ });
    assert.match(output, /src\/bad\.ts:3:\d+/);
    assert.match(output, /1 error in the 2 modules that use build-gates\/compile-time/);
    assert.doesNotMatch(output, /\(for E/, 'the error applies to every target');
    cli(['validate', '--target', 'E3', 'src/checkout.js']);
    cli(['validate', '--target', 'E3', 'src'], { fails: /\[BG102\]/ });
  } finally {
    await rm(join(root, 'src/bad.ts'));
  }

  // A specifier written with an escape is still the compile-time module (#65).
  await writeFile(join(root, 'src/escaped.js'),
    "import { env } from 'build\\u002dgates/compile-time';\nexport const on = env('E9');\n");
  try {
    const output = cli(['validate', '--all-targets'], { fails: /\[BG102\]/ });
    assert.match(output, /src\/escaped\.js:2:\d+/);
    assert.match(output, /1 error in the 2 modules that use build-gates\/compile-time/);
  } finally {
    await rm(join(root, 'src/escaped.js'));
  }

  // An Astro file that uses env() fails its build, so validate and doctor
  // report it; one that only mentions the specifier passes (#142). Vue's and
  // Svelte's are compiled, templates included (#151).
  await writeFile(join(root, 'src/Panel.astro'), "---\nimport { env } from 'build-gates/compile-time';\nconst on = env('E3');\n---\n<p>{on}</p>\n");
  await writeFile(join(root, 'src/Notes.svelte'), '<!-- See build-gates/compile-time. -->\n<p>notes</p>\n');
  const gated = name => `<script setup>\nimport { env } from 'build-gates/compile-time';\n</script>\n<template>\n  <p v-if="env('${name}')" />\n</template>\n`;
  await writeFile(join(root, 'src/Gated.vue'), gated('E3'));
  try {
    const output = cli(['validate', '--all-targets', 'src'], { fails: /\[BG104\][^]*src\/Panel\.astro/ });
    assert.match(output, /Move the code that uses env\(\) to a \.js or \.ts module/);
    assert.match(output, /1 error in the 3 modules that use build-gates\/compile-time/);
    assert.match(cli(['doctor'], { target: 'E3', fails: /\[BG104\]/ }), /^fail\s+sources\s+\[BG104\][^\n]*Panel\.astro/m);
    await rm(join(root, 'src/Panel.astro'));
    assert.match(cli(['list', 'src/Gated.vue']), /5:12\s+env\('E3'\)/);
    await writeFile(join(root, 'src/Gated.vue'), gated('E33'));
    cli(['validate', '--all-targets', 'src'], { fails: /\[BG102\][^\n]*Gated\.vue:5:16/ });
  } finally {
    await rm(join(root, 'src/Panel.astro'), { force: true });
    await rm(join(root, 'src/Gated.vue'));
    await rm(join(root, 'src/Notes.svelte'));
  }

  // retire (#148): prints the change, and makes it with --write.
  const finished = "import { env } from 'build-gates/compile-time';\nif (env('E3')) {\n  gone();\n} else {\n  kept();\n}\nexport const on = env('E3');\n";
  await mkdir(join(root, 'finished'));
  await writeFile(join(root, 'finished/a.js'), finished);
  try {
    const printed = cli(['retire', 'E3', 'finished']);
    assert.match(printed, /^-if \(env\('E3'\)\) \{$/m);
    assert.match(printed, /^\+kept\(\);$/m);
    assert.match(printed, /Nothing was written/);
    assert.equal(await readFile(join(root, 'finished/a.js'), 'utf8'), finished);
    cli(['retire', 'E33', 'finished'], { fails: /E33 is not a configured/ });
    cli(['retire', 'E3', '--as', 'maybe', 'finished'], { fails: /--as is true or false/ });
    // Nothing is written while a module doesn't compile.
    await writeFile(join(root, 'finished/b.js'), "import { env } from 'build-gates/compile-time';\nenv('E33');\n");
    cli(['retire', 'E3', '--write', 'finished'], { fails: /\[BG102\][^]*Nothing was changed/ });
    assert.equal(await readFile(join(root, 'finished/a.js'), 'utf8'), finished);
    await rm(join(root, 'finished/b.js'));
    const done = cli(['retire', 'E3', '--write', 'finished']);
    assert.match(done, /finished\/a\.js:7:19\s+false/);
    assert.equal(await readFile(join(root, 'finished/a.js'), 'utf8'), 'kept();\nexport const on = false;\n');
  } finally {
    await rm(join(root, 'finished'), { recursive: true });
  }

  // Usage errors exit with 2 and run nothing.
  cli(['validate', '--target', 'E3', '--all-targets'], { fails: usageError });
  cli(['validate', '--target', 'E3', 'missing-dir'], { fails: /missing-dir does not exist/ });
  cli(['nope'], { fails: /Unknown command: nope/ });
  console.log('cli: validate checks sources for one target or all, and fails on bad targets and modules');
}

/** Issue #149: --format json and github, and what each exit code means. */
async function verifyFormats() {
  const at = (cwd, args, { target, env = {}, status }) => {
    const { BUILD_GATES_TARGET: _target, GITHUB_WORKSPACE: _workspace, ...rest } = baseEnv;
    const result = spawnSync(process.execPath, [bin, ...args], {
      cwd, encoding: 'utf8', timeout: 60_000, env: { ...rest, ...(target && { BUILD_GATES_TARGET: target }), ...env },
    });
    assert.equal(result.status, status, `${args.join(' ')}: ${result.stdout}${result.stderr}`);
    return result;
  };
  /** The document, which is all of stdout; stderr is empty unless a test command wrote to it. */
  const json = (args, options) => {
    const { stdout, stderr } = at(root, [args[0], '--format', 'json', ...args.slice(1)], options);
    if (args[0] !== 'test') assert.equal(stderr, '');
    const { tool, command, schemaVersion, exitCode, ...rest } = JSON.parse(stdout);
    assert.deepEqual([tool, command, schemaVersion, exitCode], ['build-gates', args[0], 1, options.status]);
    return rest;
  };
  const configFile = 'build-gates.config.js';
  const dir = join(root, 'formats');
  await mkdir(join(dir, 'empty'), { recursive: true });
  try {
    // validate
    assert.deepEqual(json(['validate', '--all-targets', 'src'], { status: 0 }),
      { configFile, targets: allNames, modules: ['src/checkout.js'], problems: [] });
    await writeFile(join(dir, 'bad.ts'),
      "import { env } from 'build-gates/compile-time';\n\nexport const on = env('E9');\nexport const off = env('E8');\n");
    const { problems } = json(['validate', '--target', 'E2', 'formats'], { status: 1 });
    assert.deepEqual(problems.map(({ code, file, line, targets }) => ({ code, file, line, targets })),
      [3, 4].map(line => ({ code: 'BG102', file: 'formats/bad.ts', line, targets: ['E2'] })));
    for (const { message, column } of problems) {
      assert.match(message, /^[^[]/, 'no code prefix');
      assert.ok(column > 1);
    }

    // GitHub reads paths from the repository root, wherever the command runs.
    const github = at(dir, ['validate', '--target', 'E2', '--format', 'github', '.'], { status: 1, env: { GITHUB_WORKSPACE: root } });
    const lines = github.stdout.split('\n').filter(line => line.startsWith('::'));
    assert.equal(lines.length, 2, github.stdout);
    assert.match(lines[0], /^::error file=formats\/bad\.ts,line=3,col=\d+,title=Build Gates BG102::.*E9.* \(for E2\)/);
    assert.match(github.stderr, /\[BG102\]/, 'the text is printed too');

    // Could not check: 2, with the error in the document, even for wrong usage.
    const unchecked = (args, code, message) => {
      const { error, problems: none } = json(args, { status: 2 });
      assert.deepEqual(none, []);
      assert.equal(error.code, code);
      assert.match(error.message, message);
      return error;
    };
    unchecked(['validate'], 'BG001', /target/);
    unchecked(['validate', '--target', 'E9'], 'BG002', /E9/);
    assert.equal(unchecked(['validate', '--config', 'missing.js', '--target', 'E2'], 'BG004', /does not exist/).file, 'missing.js');
    unchecked(['validate', '--nope'], undefined, /--nope/);
    unchecked(['nope'], undefined, /Unknown command: nope/);
    unchecked(['list', '--target', 'E9'], 'BG002', /E9/);
    unchecked(['list', '--name', 'E9', 'src'], undefined, /--name E9 is not a configured/);
    unchecked(['scan', 'formats/empty'], undefined, /nothing to scan/);
    unchecked(['report', '--verify', 'formats/missing.json'], undefined, /no such file/);
    unchecked(['report', '--target', 'E2'], undefined, /--format needs --verify/);
    assert.match(at(root, ['scan', '--format', 'xml', 'src'], { status: 2 }).stderr, /--format is one of text, json, github/);
    assert.match(at(root, ['validate', '--target', 'E9', '--format=github'], { status: 2 }).stdout, /^::error [^\n]*title=Build Gates BG002::/);
    at(root, ['report', '--target', 'E9'], { status: 2 });

    // test: the command's own stdout stays out of the document.
    const script = "console.log('noise'); process.exit(process.env.BUILD_GATES_TARGET === 'E3' ? 3 : 0)";
    const tested = json(['test', '--target', 'E2', '--target', 'E3', '--', process.execPath, '-e', script], { status: 1 });
    assert.deepEqual(tested.results, [{ target: 'E2', passed: true }, { target: 'E3', passed: false, failure: 'exit code 3' }]);
    assert.deepEqual(tested.problems.map(({ targets }) => targets), [['E3']]);
    // Arguments after -- belong to the command.
    assert.match(at(root, ['test', '--target', 'E2', '--', process.execPath, '-e', '0', '--', '--format', 'json'], { status: 0 }).stdout, /Passed for every target/);
    json(['test', '--target', 'E2', '--', 'no-such-command'], { status: 2 });

    // scan
    await writeFile(join(dir, 'app.js'), "const a = 1;\nimport 'build-gates/compile-time'; // 50%, new\n");
    await writeFile(join(dir, 'image.bin'), Buffer.from([0, 1, ...Buffer.from('50%, new')]));
    await writeFile(join(dir, 'broken.js.gz'), 'not gzip');
    const scanned = json(['scan', '--forbid', '50%, new', 'formats'], { status: 1 });
    assert.deepEqual(scanned.problems.map(({ message: _message, ...rest }) => rest), [
      { kind: 'specifier', file: 'formats/app.js', line: 2, column: 9 },
      { kind: 'forbidden-text', file: 'formats/app.js', line: 2, column: 39, text: '50%, new' },
      { kind: 'forbidden-text', file: 'formats/image.bin', offset: 2, text: '50%, new' },
    ]);
    assert.deepEqual([scanned.filesScanned, scanned.stamps, scanned.unreadable], [4, [], ['formats/broken.js.gz']]);
    assert.match(at(root, ['scan', '--format', 'github', '--forbid', '50%, new', 'formats'], { status: 1 }).stdout,
      /^::error file=formats\/app\.js,line=2,col=39,title=Build Gates::contains forbidden text "50%25, new"$/m);
    await rm(join(dir, 'app.js'));
    unchecked(['scan', '--forbid', 'absent', 'formats'], undefined, /could not decompress 1 file/);

    // report --verify
    at(root, ['report', '--target', 'E2', '--output', 'formats/m.json'], { status: 0 });
    assert.deepEqual(json(['report', '--verify', 'formats/m.json', '--target', 'E2'], { status: 0 }),
      { manifestFile: 'formats/m.json', configFile, expectedTarget: 'E2', target: 'E2', problems: [] });
    const verified = json(['report', '--verify', 'formats/m.json', '--target', 'E3'], { status: 1 });
    assert.deepEqual(verified.problems, [{ kind: 'target', message: 'its target is E2, not E3', file: 'formats/m.json' }]);
    await writeFile(join(dir, 'm.json'), 'cut off');
    assert.equal(json(['report', '--verify', 'formats/m.json'], { status: 1 }).problems[0].kind, 'manifest');
    await rm(join(dir, 'bad.ts'));

    // doctor: the config and target are what it checks, so 1; a warning passes.
    const warned = json(['doctor'], { status: 0 });
    assert.equal(warned.checks.find(({ name }) => name === 'target').status, 'warn');
    assert.deepEqual([warned.problems, warned.warnings.map(({ check }) => check)], [[], ['target']]);
    const failed = json(['doctor', '--target', 'E9'], { status: 1 });
    assert.deepEqual(failed.problems.map(({ check, code }) => ({ check, code })), [{ check: 'target', code: 'BG002' }]);
    assert.match(at(root, ['doctor', '--format', 'github'], { status: 0 }).stdout, /^::warning title=Build Gates::none from --target/m);
  } finally {
    await rm(dir, { recursive: true });
  }
  console.log('cli: --format json and github report what each command found, and a command that could not check exits with 2');
}

/** Issue #155: names shared through a company package, and a check of a library before upgrading it. */
async function verifySharedNames() {
  await installTeamLibrary(root);
  const gates = join(root, 'node_modules/@acme/gates');
  await mkdir(gates, { recursive: true });
  await writeFile(join(gates, 'package.json'), JSON.stringify({ name: '@acme/gates', version: '1.0.0', type: 'module', exports: './index.js' }));
  await writeFile(join(gates, 'index.js'), "export const environments = ['E0', 'E1', 'E2', 'E3'];\nexport const groups = { LATE: ['E2', 'E3'] };\n");
  await mkdir(join(root, 'shared'));
  await writeFile(join(root, 'shared/build-gates.config.js'),
    "import { defineConfig } from 'build-gates/config';\nimport { environments, groups } from '@acme/gates';\n\nexport default defineConfig({ environments, groups });\n");
  await writeFile(join(root, 'shared/other.config.js'), "export default { environments: ['staging', 'production'] };\n");
  const library = 'node_modules/@acme/ui';
  assert.match(cli(['validate', '--all-targets', '--config', 'shared/build-gates.config.js', library]),
    /The 1 module that uses build-gates\/compile-time compiles for E0, E1, E2, E3\./);
  cli(['validate', '--all-targets', '--config', 'shared/other.config.js', library], { fails: /\[BG102\][^]*"E3"/ });
  await rm(join(root, 'shared'), { recursive: true });
  await rm(join(root, 'node_modules/@acme'), { recursive: true });
  await rm(join(root, 'node_modules/.pnpm'), { recursive: true });
  console.log('cli: a config took its names from an installed package, and validate checked an installed library against them');
}

async function verifyTest() {
  const vitestRun = [process.execPath, vitest, 'run', 'src'];
  // Each run compiles the code under test for its target; the test checks
  // the compiled release name against BUILD_GATES_TARGET.
  let output = cli(['test', '--all-targets', '--', ...vitestRun]);
  assert.match(output, /E0: passed\n {2}E1: passed\n {2}E2: passed\n {2}E3: passed\nPassed for every target\./);

  // The CLI target outranks a target set in the adapter options, as --target
  // does in-process, so the matrix cannot silently test one target four times.
  await writeFile(join(root, 'vite.pinned.config.js'),
    "import { buildGates } from 'build-gates/vite';\nexport default { plugins: [buildGates({ target: 'E0' })] };\n");
  output = cli(['test', '--all-targets', '--', ...vitestRun, '--config', 'vite.pinned.config.js']);
  assert.match(output, /Passed for every target\./);

  // A failing target fails the whole run, and every target still runs.
  output = cli(['test', '--all-targets', '--', process.execPath, '-e',
    "process.exit(process.env.BUILD_GATES_TARGET === 'E1' ? 3 : 0)"], { fails: /Failed for 1 of 4 targets/ });
  assert.match(output, /E0: passed\n {2}E1: failed \(exit code 3\)\n {2}E2: passed\n {2}E3: passed/);
  cli(['test', '--target', 'E3', '--', 'build-gates-no-such-command'], { fails: /build-gates-no-such-command was not found/ });

  // A package's bin by its name, as under npx: on Windows it is a .cmd file.
  // Its arguments arrive as written: the CLI under test repeats them.
  const pathName = Object.keys(process.env).find(name => name.toUpperCase() === 'PATH');
  const bins = { [pathName]: `${join(root, 'node_modules', '.bin')}${delimiter}${process.env[pathName]}` };
  output = run([bin, 'test', '--target', 'E3', '--', 'build-gates', 'validate', 'src'], { env: bins }).output;
  assert.match(output, /Targets: E3\.[\s\S]*E3: passed/);
  const odd = 'a "b" & echo %PATH% ^ | (c) !d! \\';
  output = run([bin, 'test', '--target', 'E3', '--', 'build-gates', odd], { env: bins, fails: /E3: failed \(exit code 2\)/ }).printed;
  assert.ok(output.includes(`Unknown command: ${odd}.`), output);

  // Targets are validated before anything runs.
  const marker = [process.execPath, '-e', "console.log('RAN')"];
  for (const [args, code] of [[[], 'BG001'], [['--target', 'E3', '--target', 'E9'], 'BG002']]) {
    output = cli(['test', ...args, '--', ...marker], { fails: new RegExp(`\\[${code}\\]`) });
    assert.doesNotMatch(output, /RAN/);
  }
  cli(['test', '--target', 'E3'], { fails: /needs a command after --/ });

  // --config reaches the host: the alternate config defines E9 but not E0,
  // so the host fails on the module's env('E0') rather than on the target.
  await mkdir(join(root, 'config'));
  await writeFile(join(root, 'config/alt.config.js'),
    "export default { environments: ['E1', 'E2', 'E3', 'E9'] };\n");
  output = cli(['test', '--config', 'config/alt.config.js', '--target', 'E9', '--', ...vitestRun],
    { fails: /Failed for 1 of 1 targets/ });
  assert.match(output, /\[BG102\][^\n]*"E0"/);
  console.log('cli: test runs Vitest once per target, outranks the adapter target, and reports failures');
}

async function verifyReport() {
  const manifest = JSON.parse(cli(['report', '--target', 'E3']));
  assert.deepEqual(Object.keys(manifest),
    ['tool', 'schemaVersion', 'target', 'environments', 'configDigest', 'configFile', 'compilerVersion']);
  assert.equal(manifest.target, 'E3');
  assert.equal(manifest.configFile, 'build-gates.config.js');
  assert.deepEqual(manifest.environments, ['E0', 'E1', 'E2', 'E3']);
  assert.match(manifest.configDigest, /^sha256:[0-9a-f]{64}$/);
  assert.equal(JSON.parse(cli(['report'], { target: 'E2' })).target, 'E2');
  cli(['report'], { fails: /\[BG001\]/ });
  cli(['report', '--target', 'E9'], { fails: /\[BG002\]/ });

  // --output writes the same bytes, with the source revision.
  assert.match(cli(['report', '--target', 'E2', '--source-revision', 'abc123', '--output', 'dist/meta/report.json']),
    /Wrote dist\/meta\/report\.json for E2\./);
  const written = await readFile(join(root, 'dist/meta/report.json'), 'utf8');
  assert.equal(written, cli(['report', '--target', 'E2', '--source-revision', 'abc123']));
  assert.equal(JSON.parse(written).sourceRevision, 'abc123');

  // --verify checks a manifest against the config and the selected target.
  assert.match(cli(['report', '--verify', 'dist/meta/report.json']), /built for E2; matches the config \(no target/);
  assert.match(cli(['report', '--verify', 'dist/meta/report.json'], { target: 'E2' }), /matches the config and target E2/);
  cli(['report', '--verify', 'dist/meta/report.json', '--target', 'E3'], { fails: /its target is E2, not E3/ });
  await writeFile(join(root, 'config/other.config.js'), "export default { environments: ['E0', 'E2'] };\n");
  cli(['report', '--verify', 'dist/meta/report.json', '--config', 'config/other.config.js'],
    { fails: /built with a different config than config\/other\.config\.js/ });
  await writeFile(join(root, 'dist/meta/bad.json'), '{"tool":"other"}');
  cli(['report', '--verify', 'dist/meta/bad.json'], { fails: /not a Build Gates manifest/ });
  cli(['report', '--verify', 'dist/meta/missing.json'], { fails: /no such file/ });
  cli(['report', '--verify', 'dist/meta/report.json', '--output', 'x.json'], { fails: usageError });
  console.log('cli: report prints and writes the manifest, and --verify checks one against the config and target');
}

async function verifyScan() {
  const viteBin = join(root, 'node_modules/vite/bin/vite.js');
  const build = (config, outDir) => run([viteBin, 'build', '--config', config, '--outDir', outDir, '--emptyOutDir'],
    { env: { BUILD_GATES_TARGET: 'E2' } });

  // A build with the plugin emits no compile-time import, but its maps embed
  // the original module, E3 branch included.
  build('vite.config.js', 'out/gated');
  let output = cli(['scan', 'out/gated'], { fails: /embeds the source of [^\n]*src\/checkout\.js, which uses build-gates\/compile-time/ });
  assert.doesNotMatch(output, /contains build-gates\/compile-time/);
  assert.match(output, /pass --allow-map-sources/);
  assert.match(cli(['scan', '--allow-map-sources', 'out/gated']),
    /Scanned \d+ files under out\/gated: no build-gates\/compile-time \(source maps not checked\)\./);

  // --forbid names text that must not ship: the E3-only string is gone from
  // the E2 code, but the map's sources still have it, and E2's own string is
  // found where it is.
  assert.match(cli(['scan', '--allow-map-sources', '--forbid', 'new checkout', 'out/gated']),
    /Scanned \d+ files under out\/gated, including dot directories and node_modules: none contains "new checkout"\.\nIn the \d+ output files: no build-gates\/compile-time \(source maps not checked\)\./);
  output = cli(['scan', '--forbid', 'new checkout', 'out/gated'], { fails: /embeds forbidden text "new checkout" in the source of [^\n]*src\/checkout\.js/ });
  output = cli(['scan', '--allow-map-sources', '--forbid', 'classic checkout', '--forbid', 'new checkout', 'out/gated'],
    { fails: /out\/gated\/assets\/[^:]+\.js:\d+:\d+: contains forbidden text "classic checkout"/ });
  assert.doesNotMatch(output, /"new checkout"/);
  cli(['scan', '--forbid', '', 'out/gated'], { fails: usageError });

  // --forbid reads every file (#64): the text in each of these is found,
  // beside a clean main.js. A file .gz, .br or .zst is decompressed first; one that
  // cannot be is a failure, since it was not read. .git is skipped.
  const forbidRoot = join(root, 'out/forbid');
  const plant = async (path, contents) => {
    await mkdir(join(forbidRoot, path, '..'), { recursive: true });
    await writeFile(join(forbidRoot, path), contents);
  };
  const { gzipSync, brotliCompressSync, zstdCompressSync } = await import('node:zlib');
  await plant('main.js', 'console.log("classic checkout");\n');
  const planted = {
    'i18n/en.json': '{ "title": "new checkout" }',
    'style.css': '.x::after { content: "new checkout"; }',
    'icon.svg': '<svg><title>new checkout</title></svg>',
    'page.rsc': '0:["$","div",null,{"children":"new checkout"}]',
    'notes.txt': 'line one\nnew checkout',
    'app.webmanifest': '{ "name": "new checkout" }',
    'widget.jsx': 'export default () => "new checkout";',
    '.next/server/app/page.js': 'module.exports = "new checkout";',
    'standalone/node_modules/server/index.js': 'module.exports = "new checkout";',
  };
  for (const [path, text] of Object.entries(planted)) await plant(path, text);
  await plant('bundle.js.gz', gzipSync('console.log("new checkout");'));
  await plant('bundle.css.br', brotliCompressSync('a::after { content: "new checkout" }'));
  // Two frames, as `zstd` writes for appended files, with a skippable frame between them (#132).
  const skippable = Buffer.from([0x50, 0x2A, 0x4D, 0x18, 3, 0, 0, 0, 1, 2, 3]);
  const zst = Buffer.concat([zstdCompressSync('// first\n'.repeat(50000)), skippable, zstdCompressSync('"new checkout"')]);
  await plant('chunk.js.zst', zst);
  await plant('image.bin', Buffer.concat([Buffer.from([0, 1, 2, 0]), Buffer.from('new checkout')]));
  await plant('.git/objects/text', 'new checkout');
  output = cli(['scan', '--forbid', 'new checkout', 'out/forbid'], { fails: /13 problems in 14 files under out\/forbid\./ });
  for (const path of Object.keys(planted)) {
    assert.match(output, new RegExp(`out/forbid/${path.replaceAll('.', '\\.')}:\\d+:\\d+: contains forbidden text "new checkout"`), path);
  }
  assert.match(output, /out\/forbid\/notes\.txt:2:1: /);
  assert.match(output, /out\/forbid\/bundle\.js\.gz:1:14: /);
  assert.match(output, /out\/forbid\/bundle\.css\.br:\d+:\d+: /);
  assert.match(output, /out\/forbid\/chunk\.js\.zst:50001:2: /);
  assert.match(output, /out\/forbid\/image\.bin:byte 4: /);
  assert.doesNotMatch(output, /\.git|main\.js/);
  // A standalone directory with nothing but node_modules is scanned, not "nothing to scan".
  assert.match(cli(['scan', '--forbid', 'new checkout', 'out/forbid/standalone'], { fails: /1 problem in 1 file/ }),
    /standalone\/node_modules\/server\/index\.js:1:\d+: contains forbidden text/);
  // A file given by name is read too, whatever its extension.
  cli(['scan', '--forbid', 'new checkout', 'out/forbid/style.css'], { fails: /style\.css:1:\d+: contains forbidden text/ });
  cli(['scan', '--forbid', 'new checkout', 'out/forbid/bundle.js.gz'], { fails: /bundle\.js\.gz:1:14: contains forbidden text/ });
  // A compressed file that cannot be decompressed fails the scan.
  await plant('broken/app.js.gz', 'not gzip');
  assert.match(cli(['scan', '--forbid', 'new checkout', 'out/forbid/broken'], { fails: /could not decompress 1 file/ }),
    /out\/forbid\/broken\/app\.js\.gz/);
  cli(['scan', '--forbid', 'new checkout', 'out/forbid/broken/app.js.gz'], { fails: /could not decompress 1 file/ });
  // Node 22.18 reads what it has of these without an error, so the scan checks that a .zst file is complete.
  const cut = { truncated: zst.subarray(0, -4), empty: Buffer.alloc(0), trailing: Buffer.concat([zst, Buffer.from('new checkout')]), other: Buffer.from('not zstd') };
  for (const [name, bytes] of Object.entries(cut)) {
    await plant(`broken-zst/${name}/app.js.zst`, bytes);
    cli(['scan', '--forbid', 'new checkout', `out/forbid/broken-zst/${name}`], { fails: /could not decompress 1 file/ });
  }
  console.log('cli scan: --forbid found the text in JSON, CSS, SVG, RSC, text, manifest and JSX files, in .gz, .br and .zst files, in a binary file, under .next and node_modules; it skipped .git, and failed on a file it could not decompress');

  // Marking the specifier external lets a build without the plugin succeed;
  // scan finds the import it leaves.
  await writeFile(join(root, 'vite.bypass.config.js'),
    "export default { build: { sourcemap: 'inline', rollupOptions: { external: ['build-gates/compile-time'] } } };\n");
  build('vite.bypass.config.js', 'out/bypass');
  output = cli(['scan', '--allow-map-sources', 'out/bypass'], { fails: /1 problem in \d+ files under out\/bypass/ });
  assert.match(output, /out\/bypass\/assets\/[^:]+\.js:\d+:\d+: contains build-gates\/compile-time/);
  assert.doesNotMatch(output, /inline source map/);
  // Inline maps are checked too.
  assert.match(cli(['scan', 'out/bypass'], { fails: /2 problems/ }), /its inline source map embeds the source of/);

  // Maps without sources, a module that mentions the specifier only in a
  // comment, and installed dependencies pass.
  await mkdir(join(root, 'out/nosources/node_modules/build-gates'), { recursive: true });
  await writeFile(join(root, 'out/nosources/app.js'), 'console.log("E2");\n//# sourceMappingURL=app.js.map\n');
  await writeFile(join(root, 'out/nosources/app.js.map'), JSON.stringify({
    version: 3, sources: ['../src/checkout.js', '../src/notes.js'],
    sourcesContent: [null, await readFile(join(root, 'src/notes.js'), 'utf8')], mappings: 'AAAA',
  }));
  await writeFile(join(root, 'out/nosources/node_modules/build-gates/compile-time.js'), "export * from 'build-gates/compile-time';\n");
  assert.match(cli(['scan', 'out/nosources']), /Scanned 2 files under out\/nosources: no build-gates\/compile-time, and no source map/);

  // An indexed map's sections are checked like separate maps.
  await mkdir(join(root, 'out/indexed'));
  await writeFile(join(root, 'out/indexed/app.js.map'), JSON.stringify({
    version: 3,
    sections: [{ offset: { line: 0, column: 0 }, map: {
      version: 3, sources: ['../src/checkout.js'], mappings: 'AAAA',
      sourcesContent: [await readFile(join(root, 'src/checkout.js'), 'utf8')],
    } }],
  }));
  cli(['scan', 'out/indexed'], { fails: /out\/indexed\/app\.js\.map: embeds the source of \.\.\/src\/checkout\.js/ });

  cli(['scan'], { fails: usageError });
  cli(['scan', 'vite.config.js.bak'], { fails: /vite\.config\.js\.bak does not exist/ });
  cli(['scan', 'package.json'], { fails: /package\.json is not a \.js, \.mjs, \.cjs, \.html, \.htm or \.map file/ });
  cli(['scan', 'out/missing'], { fails: /out\/missing does not exist/ });
  await mkdir(join(root, 'out/empty'));
  cli(['scan', 'out/empty'], { fails: /nothing to scan/ });
  // The bypassed output imports the specifier, so doctor would count it as a module.
  await rm(join(root, 'out'), { recursive: true });
  console.log('cli: scan finds a compile-time import a bypassed build leaves, and maps that embed gated modules');
}

/**
 * Groups (ADR 0013): targets stay environments, a group is never one, and a
 * manifest records the groups, so a membership change fails --verify.
 */
/**
 * ADR 0016: scan compares the stamps that builds record, and doctor warns
 * about a workspace library built with a Build Gates plugin (issue #61).
 */
async function verifyProvenance() {
  const viteBin = join(root, 'node_modules/vite/bin/vite.js');
  for (const target of ['E2', 'E3']) {
    run([viteBin, 'build', '--outDir', `out/stamp-${target}`, '--emptyOutDir'], { env: { BUILD_GATES_TARGET: target } });
  }
  // A string with the comment's text is not a stamp.
  await writeFile(join(root, 'out/stamp-E3/example.js'), "export const s = '/*! build-gates bg1:0000000000000000 */';\n");
  assert.match(cli(['scan', '--allow-map-sources', 'out/stamp-E2']), /Every Build Gates stamp is bg1:[0-9a-f]{16}, for "E2"\./);
  assert.match(cli(['scan', '--allow-map-sources', '--target', 'E3', 'out/stamp-E3']), /Every Build Gates stamp is "E3"'s \(bg1:[0-9a-f]{16}\)\./);

  // A deploy that combines a build for E3 with a part built for E2, as a
  // Module Federation host and a remote, or an app and a library, can.
  await cp(join(root, 'out/stamp-E3'), join(root, 'out/deploy'), { recursive: true });
  await cp(join(root, 'out/stamp-E2'), join(root, 'out/deploy/remote'), { recursive: true });
  let output = cli(['scan', '--allow-map-sources', 'out/deploy'], { fails: /compiled for 2 targets or configs; one deploy should hold one/ });
  assert.match(output, /out\/deploy\/remote\/build-gates\.json: compiled by Build Gates with stamp bg1:[0-9a-f]{16}, for "E2"/);
  assert.match(output, /out\/deploy\/build-gates\.json: compiled by Build Gates with stamp bg1:[0-9a-f]{16}, for "E3"/);
  // A manifest under a dot directory, as .next/server holds, counts too.
  await cp(join(root, 'out/stamp-E3'), join(root, 'out/dotted'), { recursive: true });
  await mkdir(join(root, 'out/dotted/.next/server'), { recursive: true });
  await cp(join(root, 'out/stamp-E2/build-gates.json'), join(root, 'out/dotted/.next/server/build-gates.json'));
  assert.match(cli(['scan', '--allow-map-sources', 'out/dotted'], { fails: /compiled for 2 targets or configs/ }),
    /out\/dotted\/\.next\/server\/build-gates\.json: compiled by Build Gates with stamp bg1:[0-9a-f]{16}, for "E2"/);
  // A stamp comment in an inline script of an HTML file.
  await mkdir(join(root, 'out/inline'), { recursive: true });
  const e2Stamp = JSON.parse(await readFile(join(root, 'out/stamp-E2/build-gates.json'), 'utf8')).stamp;
  await writeFile(join(root, 'out/inline/index.html'),
    `<!doctype html>\n<html><body><script type="module">console.log(1); /*! build-gates ${e2Stamp} */</script></body></html>\n`);
  assert.match(cli(['scan', '--allow-map-sources', '--target', 'E3', 'out/inline'], { fails: /1 problem in/ }),
    /out\/inline\/index\.html: compiled by Build Gates for another target or config/);
  // A > inside a quoted attribute does not end the opening tag.
  await writeFile(join(root, 'out/inline/index.html'),
    `<!doctype html>\n<script data-label="a > b" type='module'>console.log(1); /*! build-gates ${e2Stamp} */</script>\n`);
  cli(['scan', '--allow-map-sources', '--target', 'E3', 'out/inline'], { fails: /index\.html: compiled by Build Gates for another target/ });
  // </script-template> in a string does not close the script, and <scripts>
  // does not open one.
  await writeFile(join(root, 'out/inline/index.html'),
    `<scripts>/*! build-gates bg1:0000000000000000 */</scripts>\n<script>const t = "</script-template>"; /*! build-gates ${e2Stamp} */</script>\n`);
  output = cli(['scan', '--allow-map-sources', '--target', 'E3', 'out/inline'], { fails: /1 problem in/ });
  assert.match(output, /index\.html: compiled by Build Gates for another target or config \(bg1:(?!0{16})/);
  // Text before the script whose lowercase is longer, and <!-- in an
  // attribute value, do not hide the script.
  await writeFile(join(root, 'out/inline/index.html'),
    `<p>İstanbul</p><div data-marker="<!--"></div><script>console.log(1); /*! build-gates ${e2Stamp} */</script>\n`);
  cli(['scan', '--allow-map-sources', '--target', 'E3', 'out/inline'], { fails: /index\.html: compiled by Build Gates for another target/ });
  // A text-only element's content is text: <!-- in a textarea does not hide
  // the script after it, and <script> in a style or title is not a script.
  await writeFile(join(root, 'out/inline/index.html'),
    `<textarea><!--</textarea><script>console.log(1); /*! build-gates ${e2Stamp} */</script>\n`);
  cli(['scan', '--allow-map-sources', '--target', 'E3', 'out/inline'], { fails: /index\.html: compiled by Build Gates for another target/ });
  await writeFile(join(root, 'out/inline/index.html'),
    `<title><script>/*! build-gates ${e2Stamp} */</script></title><style>a::after { content: "<script>/*! build-gates ${e2Stamp} */</script>"; }</style>\n`);
  assert.match(cli(['scan', '--allow-map-sources', '--target', 'E3', 'out/inline']), /No Build Gates stamp was found\./);
  // <script in another element's attribute value is not a script.
  await writeFile(join(root, 'out/inline/index.html'),
    `<div title="<script>/*! build-gates ${e2Stamp} */</script>"></div>\n`);
  assert.match(cli(['scan', '--allow-map-sources', '--target', 'E3', 'out/inline']), /No Build Gates stamp was found\./);
  // A script inside an HTML comment never runs, so its stamp does not count.
  await writeFile(join(root, 'out/inline/index.html'),
    `<!doctype html>\n<html><body><!-- <script>console.log(1); /*! build-gates ${e2Stamp} */</script> --><script>console.log(2);</script></body></html>\n`);
  assert.match(cli(['scan', '--allow-map-sources', '--target', 'E3', 'out/inline']), /No Build Gates stamp was found\./);
  output = cli(['scan', '--allow-map-sources', '--target', 'E3', 'out/deploy'], { fails: /1 problem in/ });
  assert.match(output, /out\/deploy\/remote\/build-gates\.json: compiled by Build Gates for another target or config \(bg1:[0-9a-f]{16}, for "E2"\), not for "E3"/);
  cli(['scan', '--allow-map-sources', '--target', 'E2', 'out/stamp-E3'], { fails: /not for "E2"/ });
  cli(['scan', '--target', 'E9', 'out/stamp-E3'], { fails: /\[BG002\]/ });
  cli(['scan', '--config', 'build-gates.config.js', 'out/stamp-E3'], { fails: usageError });
  // Outputs of two targets in one directory (#164): the manifest names the
  // last build, and records the file that the first one left.
  const e2 = JSON.parse(await readFile(join(root, 'out/stamp-E2/build-gates.json'), 'utf8'));
  const mixed = JSON.parse(await readFile(join(root, 'out/stamp-E3/build-gates.json'), 'utf8'));
  mixed.others = [{ target: 'E2', configDigest: e2.configDigest, stamp: e2.stamp, outputs: ['left.js'] }];
  await cp(join(root, 'out/stamp-E3'), join(root, 'out/mixed'), { recursive: true });
  await writeFile(join(root, 'out/mixed/build-gates.json'), JSON.stringify(mixed));
  // Not when the file is gone.
  cli(['scan', '--allow-map-sources', '--target', 'E3', 'out/mixed']);
  cli(['report', '--verify', 'out/mixed/build-gates.json', '--target', 'E3']);
  await writeFile(join(root, 'out/mixed/left.js'), 'console.log("E2");\n');
  output = cli(['scan', '--allow-map-sources', '--target', 'E3', 'out/mixed'], { fails: /1 problem in/ });
  assert.match(output, /out\/mixed\/left\.js: compiled by Build Gates for another target or config \(bg1:[0-9a-f]{16}, for "E2"\), not for "E3"/);
  cli(['scan', '--allow-map-sources', 'out/mixed'], { fails: /compiled for 2 targets or configs/ });
  cli(['report', '--verify', 'out/mixed/build-gates.json', '--target', 'E3'],
    { fails: /does not match: left\.js beside it was compiled for E2 by an earlier build/ });
  console.log('cli scan and report --verify: a file another target\'s build left beside the manifest failed both');
  console.log('cli scan: one build passed with its stamp; a deploy mixing E2 and E3 builds failed, and with --target E3 named the E2 part');

  // doctor: a workspace library built with a plugin, and an Nx library.
  const ws = join(root, 'workspaces/libraries');
  const write = async (path, contents) => {
    await mkdir(join(path, '..'), { recursive: true });
    await writeFile(path, typeof contents === 'string' ? contents : JSON.stringify(contents));
  };
  const plugin = "import { buildGates } from 'build-gates/vite';\nexport default { plugins: [buildGates()] };\n";
  await write(join(ws, 'package.json'), { private: true, type: 'module', workspaces: ['apps/*', 'libs/*'] });
  await write(join(ws, 'build-gates.config.js'), "export default { environments: ['E2', 'E3'] };\n");
  await write(join(ws, 'apps/web/package.json'), { name: 'web', dependencies: { '@acme/ui': '*', '@acme/tested': '*' } });
  await write(join(ws, 'apps/web/vite.config.js'), plugin);
  await write(join(ws, 'libs/ui/package.json'), { name: '@acme/ui' });
  await write(join(ws, 'libs/ui/vite.config.ts'), plugin);
  await write(join(ws, 'libs/tested/package.json'), { name: '@acme/tested' });
  await write(join(ws, 'libs/tested/vitest.config.ts'), plugin);
  const doctorIn = dir => runIn(dir, { ...baseEnv, BUILD_GATES_TARGET: 'E3' })([bin, 'doctor']).stdout;
  output = doctorIn(join(ws, 'apps/web'));
  assert.match(output, /^warn\s+workspace libraries\s+libs\/ui builds with a Build Gates plugin in vite\.config\.ts \(build-gates\/vite\), and apps\/web depends on it$/m);
  assert.doesNotMatch(output, /libs\/tested builds/);
  await rm(join(ws, 'libs/ui/vite.config.ts'));
  assert.match(doctorIn(ws), /^ok\s+workspace libraries\s+no library among 3 workspace packages builds with a Build Gates plugin$/m);
  // Nx: a project.json library without a package.json of its own.
  await write(join(ws, 'nx.json'), {});
  await write(join(ws, 'libs/nx-lib/project.json'), { name: 'nx-lib', projectType: 'library' });
  await write(join(ws, 'libs/nx-lib/rollup.config.mjs'), "import { buildGates } from 'build-gates/rollup';\n");
  assert.match(doctorIn(ws), /^warn\s+workspace libraries\s+libs\/nx-lib builds with a Build Gates plugin in rollup\.config\.mjs \(build-gates\/rollup\), and its Nx project is a library$/m);
  // The workspace root as the app, and pnpm's inline package list.
  const pnpmWs = join(root, 'workspaces/pnpm-root');
  await write(join(pnpmWs, 'package.json'), { name: 'root-app', private: true, dependencies: { '@acme/ui': 'workspace:*' } });
  await write(join(pnpmWs, 'pnpm-workspace.yaml'), "packages: ['packages/*']\n");
  await write(join(pnpmWs, 'build-gates.config.js'), "export default { environments: ['E2', 'E3'] };\n");
  await write(join(pnpmWs, 'packages/ui/package.json'), { name: '@acme/ui' });
  await write(join(pnpmWs, 'packages/ui/vite.config.js'), plugin);
  assert.match(doctorIn(pnpmWs), /^warn\s+workspace libraries\s+packages\/ui builds with a Build Gates plugin in vite\.config\.js \(build-gates\/vite\), and \(the workspace root\) depends on it$/m);
  // A brace pattern's comma is not an item separator.
  await write(join(pnpmWs, 'pnpm-workspace.yaml'), "packages: ['packages/{ui,shared}', tools/*]  # inline\n");
  assert.match(doctorIn(pnpmWs), /^warn\s+workspace libraries\s+packages\/ui builds with a Build Gates plugin/m);
  console.log('cli doctor: warned about a workspace library and an Nx library built with a plugin, not about an app or a test config; the workspace root counts as a dependent, and pnpm\'s inline list is read');
}

async function verifyGroups() {
  const configFile = join(root, 'build-gates.config.js');
  const original = await readFile(configFile, 'utf8');
  await writeFile(configFile, configSource(allNames, { EARLY: ['E0', 'E1'] }));
  await writeFile(join(root, 'src/early.js'),
    "import { env } from 'build-gates/compile-time';\nexport const early = env('EARLY', 'E2');\n");
  try {
    assert.match(cli(['validate', '--all-targets']),
      /Targets: E0, E1, E2, E3\.\nAll 2 modules that use build-gates\/compile-time compile for E0, E1, E2, E3\./);
    cli(['validate', '--target', 'EARLY'], { fails: /\[BG002\][^\n]*"EARLY"[^\n]*is a group, not an environment/ });
    const output = cli(['test', '--target', 'EARLY', '--', process.execPath, '-e', "console.log('RAN')"],
      { fails: /\[BG002\][^\n]*is a group/ });
    assert.doesNotMatch(output, /RAN/);

    cli(['report', '--target', 'E1', '--output', 'dist/meta/groups.json']);
    const written = JSON.parse(await readFile(join(root, 'dist/meta/groups.json'), 'utf8'));
    assert.deepEqual(Object.keys(written),
      ['tool', 'schemaVersion', 'target', 'environments', 'groups', 'configDigest', 'configFile', 'compilerVersion']);
    assert.deepEqual(written.groups, { EARLY: ['E0', 'E1'] });
    assert.match(cli(['report', '--verify', 'dist/meta/groups.json', '--target', 'E1']), /matches the config and target E1/);
    await writeFile(configFile, configSource(allNames, { EARLY: ['E0'] }));
    cli(['report', '--verify', 'dist/meta/groups.json', '--target', 'E1'], { fails: /built with a different config/ });
  } finally {
    await rm(join(root, 'src/early.js'));
    await writeFile(configFile, original);
  }
  console.log('cli: with groups, validate and test run environments only, a group is not a target, and --verify catches a membership change');
}

/** Issue #148: every env() call, and where it is true. */
async function verifyList() {
  const configFile = join(root, 'build-gates.config.js');
  const original = await readFile(configFile, 'utf8');
  const dir = join(root, 'gates');
  await mkdir(dir);
  await writeFile(configFile, configSource(allNames, { EARLY: ['E0', 'E1'], LATE: ['E2', 'E3'] }));
  await writeFile(join(dir, 'a.ts'), "import { env } from 'build-gates/compile-time';\n" +
    "export const early = env('EARLY', 'E2'); export const all = env('EARLY', 'LATE');\nexport const last: boolean = env('E3');\n");
  // An alias, and a local function with the same name: these need scopes.
  await writeFile(join(dir, 'b.js'), "import { env as on } from 'build-gates/compile-time';\n" +
    "export const b = on(`E3`);\nexport const c = (on => on('E1'))(x => x);\n");
  await writeFile(join(dir, 'none.js'), "// build-gates/compile-time\nexport const env = name => name;\nenv('E3');\n");
  const gates = (args, options) => JSON.parse(cli(['list', '--format', 'json', ...args, 'gates'], options)).gates
    .map(({ file, line, column, names, environments }) => [`${file}:${line}:${column}`, names.join(), environments.join()]);
  const early = ['gates/a.ts:2:22', 'EARLY,E2', 'E0,E1,E2'];
  const all = ['gates/a.ts:2:61', 'EARLY,LATE', 'E0,E1,E2,E3'];
  const last = ['gates/a.ts:3:30', 'E3', 'E3'];
  const alias = ['gates/b.js:2:18', 'E3', 'E3'];
  try {
    assert.deepEqual(gates([]), [early, all, last, alias]);
    assert.deepEqual(gates([], { target: 'E0' }), [early, all, last, alias], 'the variable is for builds');
    assert.deepEqual(gates(['--target', 'E3']), [all, last, alias]);
    assert.deepEqual(gates(['--name', 'E3']), [last, alias]);
    assert.deepEqual(gates(['--name', 'EARLY', '--target', 'E3']), [all]);
    const text = cli(['list', 'gates']);
    assert.match(text, /^gates\/a\.ts\n {2}2:22 +env\('EARLY', 'E2'\) {2}true for E0, E1, E2\n {2}2:61 +env\('EARLY', 'LATE'\) {2}true for every environment$/m);
    assert.match(text, /^4 env\(\) calls in 2 modules\. 1 is true for every environment/m);
    assert.match(cli(['list', '--name', 'E3', 'gates']), /^2 of 4 env\(\) calls in 2 modules\.$/m);

    // The calls that a module's error leaves out are said to be missing.
    await writeFile(join(dir, 'bad.js'), "import { env } from 'build-gates/compile-time';\nenv('E3'); env('E9');\n");
    assert.match(cli(['list', 'gates'], { fails: /\[BG102\]/ }), /4 env\(\) calls[\s\S]*leaves out 1 module that does not compile/);
  } finally {
    await rm(dir, { recursive: true });
    await writeFile(configFile, original);
  }
  console.log('cli: list shows each env() call and where it is true, by target and by name, and says which modules it leaves out');
}

async function verifyDoctor() {
  await writeFile(join(root, 'tsconfig.json'),
    JSON.stringify({ compilerOptions: { module: 'esnext', moduleResolution: 'bundler', noEmit: true } }));
  let output = cli(['doctor'], { target: 'E3' });
  for (const line of [
    /ok {4}config +build-gates\.config\.js: E0, E1, E2, E3/,
    /ok {4}target +E3, from BUILD_GATES_TARGET/,
    new RegExp(`ok {4}vite +vite ${hosts.vite.replaceAll('.', '\\.')}, in the tested range`),
    /ok {4}vite adapter +vite\.config\.js uses build-gates\/vite/,
    new RegExp(`ok {4}vitest +vitest ${hosts.vitest.replaceAll('.', '\\.')}, in the tested range`),
    /ok {4}vitest adapter +vite\.config\.js uses build-gates\/vite/,
    new RegExp(`ok {4}typescript +TypeScript ${typescript} resolves build-gates/compile-time`),
    /ok {4}sources +1 module uses build-gates\/compile-time and compiles/,
    /it is not a safeguard/,
  ]) assert.match(output, line);

  // The config line lists the groups (ADR 0013).
  const configFile = join(root, 'build-gates.config.js');
  const original = await readFile(configFile, 'utf8');
  await writeFile(configFile, configSource(allNames, { EARLY: ['E0', 'E1'], LATE: ['E3'] }));
  try {
    assert.match(cli(['doctor'], { target: 'E3' }),
      /ok {4}config +build-gates\.config\.js: E0, E1, E2, E3; groups EARLY \(E0, E1\), LATE \(E3\)\n/);
  } finally {
    await writeFile(configFile, original);
  }

  // Warnings: no target in this shell, and a Vite config without the adapter.
  await writeFile(join(root, 'vite.config.js'), 'export default {};\n');
  output = cli(['doctor']);
  assert.match(output, /warn {2}target +none from --target or BUILD_GATES_TARGET/);
  assert.match(output, /warn {2}vite adapter +vite\.config\.js does not mention build-gates\/vite/);

  // Failures: TypeScript resolution that does not look in node_modules, an
  // unknown target, and a missing config.
  await writeFile(join(root, 'tsconfig.json'),
    JSON.stringify({ compilerOptions: { module: 'esnext', moduleResolution: 'classic' } }));
  output = cli(['doctor', '--target', 'E9'], { fails: new RegExp(`fail {2}typescript +TypeScript ${typescript} cannot resolve`) });
  assert.match(output, /fail {2}target +\[BG002\]/);
  await rm(join(root, 'build-gates.config.js'));
  output = cli(['doctor'], { fails: /fail {2}config +\[BG004\]/ });
  assert.match(output, /skip {2}sources +needs a valid config/);
  console.log('cli: doctor reports config, target, host, adapter, TypeScript and source checks');
}

/**
 * Issue #62: doctor's task-runner check reads named inputs, target defaults,
 * negated patterns, and a project in package.json for Nx, and
 * globalDependencies, an env wildcard, and a package turbo.json that extends
 * the root's with $TURBO_EXTENDS$ for Turborepo. The nx and turborepo checks
 * run the runners themselves.
 */
async function verifyRunnerInputs() {
  const write = async (path, contents) => {
    await mkdir(join(path, '..'), { recursive: true });
    await writeFile(path, typeof contents === 'string' ? contents : JSON.stringify(contents));
  };
  const appConfig = [
    "import { groups } from '../../config/groups.js';",
    "import { names } from './names.spec.js';",
    'export default { environments: names, groups };',
  ].join('\n');
  const shared = async ws => {
    await write(join(ws, 'config/groups.js'), "export const groups = { LATE: ['E3'] };\n");
    await write(join(ws, 'package.json'), { private: true, type: 'module', workspaces: ['apps/*'] });
  };
  const doctorIn = dir => runIn(dir, baseEnv)([bin, 'doctor']).stdout;

  const nx = join(root, 'runners/nx');
  await shared(nx);
  await write(join(nx, 'nx.json'), {
    namedInputs: {
      default: ['{projectRoot}/**/*', 'sharedGlobals'],
      sharedGlobals: ['{workspaceRoot}/config/**'],
      production: ['default', '!{projectRoot}/**/*.spec.js'],
    },
    targetDefaults: { build: { cache: true, inputs: ['production', { env: 'BUILD_GATES_TARGET' }] } },
  });
  await write(join(nx, 'apps/a/package.json'), { name: 'a', nx: { targets: { build: {} } } });
  await write(join(nx, 'apps/a/build-gates.config.js'), appConfig);
  await write(join(nx, 'apps/a/names.spec.js'), "export const names = ['E2', 'E3'];\n");
  let output = doctorIn(join(nx, 'apps/a'));
  assert.match(output, /^warn\s+nx inputs\s+build: no input covers apps\/a\/names\.spec\.js, imported by the config; add "\{projectRoot\}\/names\.spec\.js"$/m);
  assert.doesNotMatch(output, /no input covers (?:config\/groups|apps\/a\/build-gates)/);

  // project.json with comments and a trailing comma, and no package.json of
  // its own. The executor's defaults apply over the target name's, and an
  // ignored file is not hashed even when a glob covers it.
  await write(join(nx, 'apps/c/project.json'), [
    '{',
    '  // A comment, as Nx allows.',
    '  "name": "c",',
    '  "targets": { "build": { "executor": "@acme/vite:build", }, },',
    '}',
  ].join('\n'));
  await write(join(nx, 'apps/c/build-gates.config.js'), [
    "import { names } from './generated/names.js';",
    'export default { environments: names };',
  ].join('\n'));
  await write(join(nx, 'apps/c/generated/names.js'), "export const names = ['E2', 'E3'];\n");
  await write(join(nx, 'apps/c/.gitignore'), 'generated/\n');
  const nxJson = JSON.parse(await readFile(join(nx, 'nx.json'), 'utf8'));
  nxJson.targetDefaults['@acme/vite:build'] = { inputs: ['{projectRoot}/**/*', { env: 'BUILD_GATES_TARGET' }] };
  nxJson.targetDefaults.build.inputs = ['{workspaceRoot}/**/*', { env: 'BUILD_GATES_TARGET' }];
  await write(join(nx, 'nx.json'), nxJson);
  output = doctorIn(join(nx, 'apps/c'));
  assert.match(output, /^warn\s+nx inputs\s+build: no input covers apps\/c\/generated\/names\.js, imported by the config/m);
  assert.doesNotMatch(output, /no input covers apps\/c\/build-gates/);
  nxJson.targetDefaults['@acme/vite:build'].inputs[0] = '{projectRoot}/src/**';
  await write(join(nx, 'nx.json'), nxJson);
  assert.match(doctorIn(join(nx, 'apps/c')), /^warn\s+nx inputs\s+build: no input covers apps\/c\/build-gates\.config\.js, the config/m);

  // An exclusion applies wherever it is in the list; a fileset of
  // dependencies covers no file of this project; a target that is not
  // cached cannot restore a stale build.
  const projectE = inputs => write(join(nx, 'apps/e/project.json'), {
    name: 'e', targets: { build: { executor: 'nx:run-commands', inputs } },
  });
  await write(join(nx, 'apps/e/build-gates.config.js'), "export default { environments: ['E2', 'E3'] };\n");
  const configWarning = /^warn\s+nx inputs\s+build: no input covers apps\/e\/build-gates\.config\.js, the config/m;
  await projectE(['!{projectRoot}/build-gates.config.js', '{projectRoot}/**/*', { env: 'BUILD_GATES_TARGET' }]);
  assert.match(doctorIn(join(nx, 'apps/e')), configWarning);
  // Globs as Nx expands them (#131), each compared with the tasks Nx 24.1.1
  // runs again after a config edit. Nx reads !(…) unlike a shell, so doctor
  // says it cannot tell, and never that such an input covers the file.
  for (const [glob, covers] of [['+(build-gates|other).config.js', true], ['[bo]*.config.js', true], ['[!x]*.config.js', true],
    ['*.config.[jt]s', true], ['*.{config,{a,b}}.js', true], ['@(x|y).config.js', false], ['[!b]*.config.js', false], ['[c-z]*.config.js', false]]) {
    await projectE([`{projectRoot}/${glob}`, { env: 'BUILD_GATES_TARGET' }]);
    (covers ? assert.doesNotMatch : assert.match)(doctorIn(join(nx, 'apps/e')), configWarning, glob);
    await projectE(['{projectRoot}/**/*', `!{projectRoot}/${glob}`, { env: 'BUILD_GATES_TARGET' }]);
    (covers ? assert.match : assert.doesNotMatch)(doctorIn(join(nx, 'apps/e')), configWarning, `!${glob}`);
  }
  for (const inputs of [['{projectRoot}/!(build-gates).config.js'], ['{projectRoot}/**/*', '!{projectRoot}/!(build-gates).config.js']]) {
    await projectE([...inputs, { env: 'BUILD_GATES_TARGET' }]);
    assert.match(doctorIn(join(nx, 'apps/e')), /^warn\s+nx inputs\s+build: doctor cannot tell whether an input with !\(…\) covers apps\/e\/build-gates\.config\.js/m);
  }
  await projectE([{ fileset: '{projectRoot}/**/*', dependencies: true }, { env: 'BUILD_GATES_TARGET' }]);
  assert.match(doctorIn(join(nx, 'apps/e')), configWarning);
  await write(join(nx, 'apps/e/project.json'), {
    name: 'e', targets: { build: { cache: false, inputs: [{ env: 'BUILD_GATES_TARGET' }] } },
  });
  assert.match(doctorIn(join(nx, 'apps/e')), /^ok\s+nx inputs\s+build: cache is false, so Nx always runs it$/m);

  // Nx merges package.json's nx key with project.json: the package narrows
  // the named input that the project.json target uses.
  await write(join(nx, 'apps/f/package.json'), { name: 'f', nx: { namedInputs: { production: ['{projectRoot}/src/**'] } } });
  await write(join(nx, 'apps/f/project.json'), {
    name: 'f', targets: { build: { executor: 'nx:run-commands', inputs: ['production', { env: 'BUILD_GATES_TARGET' }] } },
  });
  await write(join(nx, 'apps/f/build-gates.config.js'), "export default { environments: ['E2', 'E3'] };\n");
  assert.match(doctorIn(join(nx, 'apps/f')), /^warn\s+nx inputs\s+build: no input covers apps\/f\/build-gates\.config\.js, the config/m);

  const turbo = join(root, 'runners/turbo');
  await shared(turbo);
  await write(join(turbo, 'turbo.json'), {
    globalDependencies: ['config/**'],
    tasks: { build: { env: ['BUILD_GATES_*'], inputs: ['src/**'] } },
  });
  await write(join(turbo, 'apps/b/package.json'), { name: 'b', scripts: { build: 'vite build' } });
  await write(join(turbo, 'apps/b/turbo.json'), {
    extends: ['//'], tasks: { build: { inputs: ['$TURBO_EXTENDS$', '*.js', '!*.spec.js'] } },
  });
  await write(join(turbo, 'apps/b/build-gates.config.js'), appConfig);
  await write(join(turbo, 'apps/b/names.spec.js'), "export const names = ['E2', 'E3'];\n");
  output = doctorIn(join(turbo, 'apps/b'));
  assert.match(output, /^warn\s+turborepo inputs\s+build: no input covers apps\/b\/names\.spec\.js, imported by the config; add "names\.spec\.js"$/m);
  assert.doesNotMatch(output, /no input covers (?:config\/groups|apps\/b\/build-gates)/);

  // $TURBO_DEFAULT$ leaves out ignored files, and a `!` env pattern removes the target.
  await write(join(turbo, 'apps/d/package.json'), { name: 'd', scripts: { build: 'vite build' } });
  await write(join(turbo, 'apps/d/turbo.json'), [
    '{ "extends": ["//"], // A comment, as Turborepo allows.',
    '  "tasks": { "build": { "inputs": ["$TURBO_DEFAULT$"] } } }',
  ].join('\n'));
  await write(join(turbo, 'apps/d/build-gates.config.js'), [
    "import { names } from './generated/names.js';",
    'export default { environments: names };',
  ].join('\n'));
  await write(join(turbo, 'apps/d/generated/names.js'), "export const names = ['E2', 'E3'];\n");
  await write(join(turbo, '.gitignore'), 'node_modules\ngenerated\n');
  output = doctorIn(join(turbo, 'apps/d'));
  assert.match(output, /^warn\s+turborepo inputs\s+build: no input covers apps\/d\/generated\/names\.js, imported by the config/m);
  assert.doesNotMatch(output, /no input covers apps\/d\/build-gates/);
  await write(join(turbo, 'apps/d/turbo.json'), {
    extends: ['//'], tasks: { build: { env: ['BUILD_GATES_*', '!BUILD_GATES_TARGET'], inputs: ['$TURBO_DEFAULT$'] } },
  });
  assert.match(doctorIn(join(turbo, 'apps/d')), /^warn\s+turborepo inputs\s+no task for d in turbo\.json declares BUILD_GATES_TARGET/m);

  // An empty input list means the default inputs; a structured input covers
  // no file here; a task that is not cached cannot restore a stale build.
  const taskE = task => write(join(turbo, 'apps/e/turbo.json'), { extends: ['//'], tasks: { build: task } });
  await write(join(turbo, 'apps/e/package.json'), { name: 'e', scripts: { build: 'vite build' } });
  await write(join(turbo, 'apps/e/build-gates.config.js'), "export default { environments: ['E2', 'E3'] };\n");
  await taskE({ inputs: [] });
  assert.match(doctorIn(join(turbo, 'apps/e')), /^ok\s+turborepo inputs\s+build: the inputs cover the config/m);
  await taskE({ inputs: [{ mode: 'jit', globs: ['generated/**'] }, 'src/**'] });
  assert.match(doctorIn(join(turbo, 'apps/e')),
    /^warn\s+turborepo inputs\s+build: no input covers apps\/e\/build-gates\.config\.js, the config; add "build-gates\.config\.js"$/m);
  await taskE({ cache: false, inputs: ['src/**'] });
  assert.match(doctorIn(join(turbo, 'apps/e')), /^ok\s+turborepo inputs\s+build: cache is false, so Turborepo always runs it$/m);

  // Turborepo always hashes the package's package.json, which can hold the config.
  await write(join(turbo, 'apps/f/package.json'), {
    name: 'f', scripts: { build: 'vite build' }, 'build-gates': { environments: ['E2', 'E3'] },
  });
  await write(join(turbo, 'apps/f/turbo.json'), { extends: ['//'], tasks: { build: { inputs: ['src/**'] } } });
  assert.match(doctorIn(join(turbo, 'apps/f')), /^ok\s+turborepo inputs\s+build: the inputs cover the config/m);

  // A task's exclusion does not cancel a global dependency.
  const rootTurbo = JSON.parse(await readFile(join(turbo, 'turbo.json'), 'utf8'));
  rootTurbo.globalDependencies.push('apps/g/build-gates.config.js');
  await write(join(turbo, 'turbo.json'), rootTurbo);
  await write(join(turbo, 'apps/g/package.json'), { name: 'g', scripts: { build: 'vite build' } });
  await write(join(turbo, 'apps/g/turbo.json'), {
    extends: ['//'], tasks: { build: { inputs: ['src/**', '!build-gates.config.js'] } },
  });
  await write(join(turbo, 'apps/g/build-gates.config.js'), "export default { environments: ['E2', 'E3'] };\n");
  assert.match(doctorIn(join(turbo, 'apps/g')), /^ok\s+turborepo inputs\s+build: the inputs cover the config/m);

  // Outside a workspace, doctor has no task-runner check.
  const plain = join(root, 'runners/plain');
  await write(join(plain, 'build-gates.config.cjs'), "module.exports = { environments: ['E3'] };\n");
  assert.doesNotMatch(doctorIn(plain), /inputs/);
  console.log('cli doctor: the Nx and Turborepo input checks read named inputs, target defaults, package.json projects, negated patterns, globalDependencies, env wildcards and negation, $TURBO_EXTENDS$, comments, executor defaults, ignored files, exclusions in any order, dependency filesets, empty and structured inputs, uncached tasks, merged Nx project files, global dependencies, and package.json');
}

/**
 * Issue #81: a project without a config of its own uses one found above it,
 * even outside its repository. doctor warns about it, the manifest records
 * the path, and report --verify prints it.
 */
async function verifyStrayConfig() {
  const stray = join(root, 'stray');
  const app = join(stray, 'projects/app');
  await mkdir(join(app, '.git'), { recursive: true });
  await writeFile(join(stray, 'package.json'), '{ "type": "module" }\n');
  await writeFile(join(stray, 'build-gates.config.js'),
    "export default { environments: ['qa', 'prod'], groups: { live: ['qa', 'prod'] } };\n");
  await writeFile(join(app, 'package.json'), '{ "type": "module" }\n');
  const inApp = runIn(app, baseEnv);
  const doctorOutput = inApp([bin, 'doctor', '--target', 'qa']).output;
  assert.match(doctorOutput, /^warn\s+config\s+[^\n]*stray\/build-gates\.config\.js: qa, prod; groups live \(qa, prod\)\n\s+This config is outside the repository at [^\n]*stray\/projects\/app/m);
  // Named explicitly, it is meant: no warning.
  assert.match(inApp([bin, 'doctor', '--target', 'qa', '--config', '../../build-gates.config.js']).stdout, /^ok\s+config\s/m);
  // The manifest records which file it was, relative to the working directory.
  const manifest = JSON.parse(inApp([bin, 'report', '--target', 'qa']).stdout);
  assert.equal(manifest.configFile, '../../build-gates.config.js');
  inApp([bin, 'report', '--target', 'qa', '--output', 'dist/build-gates.json']);
  assert.match(inApp([bin, 'report', '--verify', 'dist/build-gates.json', '--target', 'qa']).stdout,
    /built for qa; matches the config and target qa\. Built with the config \.\.\/\.\.\/build-gates\.config\.js\./);
  console.log('cli: a config from above the repository is a doctor warning, unless named; the manifest records its path, and report --verify prints it');
}

try {
  await prepare();
  await verifyValidate();
  await verifyFormats();
  await verifySharedNames();
  await verifyOldNode();
  await verifyTest();
  await verifyReport();
  await verifyGroups();
  await verifyList();
  await verifyScan();
  await verifyProvenance();
  await verifyDoctor();
  await verifyRunnerInputs();
  await verifyStrayConfig();
} finally {
  await removeRoot(root);
}
