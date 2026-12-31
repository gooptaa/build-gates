// The build-gates command: check that sources compile for each target, run a
// command once per target, and check a project's setup. None of these replace
// the adapters: a build that skips its adapter still fails on its own.
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { basename, dirname, extname, join, relative, resolve } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { parseArgs } from 'node:util';
import { brotliDecompressSync, gunzipSync } from 'node:zlib';

import { spawn } from 'cross-spawn';

import {
  BuildGatesError, codes, CLI_CONFIG_ENV_VAR, CLI_TARGET_ENV_VAR, COMPILE_TIME_SPECIFIER, TARGET_ENV_VAR,
  componentExtensions, componentReferencesCompileTime, configDigest, createManifest, inlineScripts, manifestRecords, loadConfig, loadConfigGraph, locateConfig, referencesCompileTime, resolveBuildGates,
  resolveTarget, retire, selectTarget, serializeManifest, stampsIn, supportedExtensions, targetStamp, transform, validateConfig,
} from '#core';

import { dataPath, errorProblems, exitCodes, formats, relativeTo, toGithub, toJson } from './cli-output.js';
import { adapterSteps, newConfig, runnerSteps } from './init.js';
import { checkRunnerInputs } from './runner-inputs.js';
import { checkWorkspaceLibraries } from './workspace-libraries.js';
import { decompressZstd } from './zstd.js';

const pkg = createRequire(import.meta.url)('./package.json');

const usage = `Usage: build-gates <command> [options]

Commands:
  init                   Write a config with --environments <names>, or with the names
                         you type, and print what to add for each of the
                         project's tools. Changes no existing file.
  validate [paths...]    Check that every module that uses ${COMPILE_TIME_SPECIFIER}
                         compiles for the target, or for every target.
  list [paths...]        Show each env() call, and the environments where it is
                         true. --target shows those that are true for it, and
                         --name those that name an environment or a group.
  retire <name>          Take a finished environment or group out of the code, and
                         simplify what is left. Prints the change, and makes it
                         with --write. --as true keeps the gated code for every
                         environment; the default for an environment is false.
  test -- <command>      Run a command once for each target and report each result.
  doctor                 Check the config, target, installed hosts, adapter setup,
                         TypeScript resolution, sources, Nx or Turborepo cache
                         inputs, and workspace libraries built on their own.
  report                 Print the build manifest for the target, or write it with
                         --output. --verify <file> checks a build's manifest
                         against the config and the target.
  scan <paths...>        Check built output for a leftover ${COMPILE_TIME_SPECIFIER}
                         import, and for source maps that embed modules using it.
                         --allow-map-sources skips the source map check;
                         --forbid <text> also fails on that text, such as a
                         string only another target's code contains, in every
                         file under the paths, including dot directories,
                         node_modules, and .gz, .br and .zst files. It also fails when
                         the output was compiled for more than one target or
                         config, by the stamps in its comments and
                         build-gates.json files; with --target, when any stamp
                         is not that target's.

Options:
  --target <name>        The target. validate and doctor default to ${TARGET_ENV_VAR};
                         test accepts it more than once.
  --all-targets          Every configured environment (validate and test).
  --name <name>          The environment or group whose calls list shows.
  --environments <names> The environments for init, separated by commas.
  --config <path>        The config file. Defaults to the nearest one above the
                         working directory.
  --format <format>      text (the default), json for one JSON document on
                         stdout, or github to add GitHub Actions annotations.
  -h, --help             Show this help.
  -v, --version          Show the version.

Exit codes: 0 when the check passes, 1 when it finds a problem, and 2 when it
could not check, such as on a usage error, an invalid config or an unknown target.`;

class UsageError extends Error {}
/** The command could not check what it was asked to, for a reason other than its usage. */
class NotRunError extends Error {}

let format = 'text';
/** Print for a person. With --format json, only the JSON document is printed. */
const say = text => { if (format !== 'json') console.log(text); };
const complain = text => { if (format !== 'json') console.error(text); };

/** A path relative to the working directory when it is inside it, else absolute. */
const display = file => relativeTo(process.cwd(), file);
const plural = (count, one, many) => `${count} ${count === 1 ? one : many}`;

function parse(args, options) {
  try {
    return parseArgs({ args, allowPositionals: true, strict: true, options: { ...options, format: { type: 'string' }, help: { type: 'boolean', short: 'h' } } });
  } catch (error) {
    if (error.code?.startsWith('ERR_PARSE_ARGS')) throw new UsageError(error.message);
    throw error;
  }
}

/** The validated config, located as the adapters would locate it. */
function readConfig(configPath) {
  const found = locateConfig({ cli: { config: configPath } });
  try {
    return { file: found.file, config: validateConfig(loadConfig(found), found.file) };
  } catch (error) {
    if (error instanceof BuildGatesError) error.configFile = found.file;
    throw error;
  }
}

/**
 * One resolution per selected target: every configured environment, each
 * --target given, or else the target the environment selects. Validates the
 * config and every name before anything runs.
 */
function resolveTargets({ target, 'all-targets': allTargets, config }) {
  const targets = [target ?? []].flat();
  if (allTargets && targets.length > 0) throw new UsageError('Pass either --target or --all-targets, not both.');
  const names = allTargets ? readConfig(config).config.environments : targets;
  if (names.length === 0) return [resolveBuildGates({ cli: { config } })];
  return [...new Set(names)].map(name => resolveBuildGates({ cli: { target: name, config } }));
}

const isDeclaration = file => /\.d\.[cm]?ts$/.test(file);

/**
 * Files under the given paths that `accept` takes, skipping node_modules and
 * dot directories, or with `everything`, only .git. Symbolic links are not
 * followed.
 */
async function findFiles(paths, accept, { everything = false } = {}) {
  const files = [];
  const skip = name => (everything ? name === '.git' : name === 'node_modules' || name.startsWith('.'));
  async function walk(dir) {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      if (skip(entry.name)) continue;
      const path = join(dir, entry.name);
      if (entry.isDirectory()) await walk(path);
      else if (entry.isFile() && accept(path)) files.push(path);
    }
  }
  for (const path of paths.map(item => resolve(item))) {
    let stats;
    try {
      stats = statSync(path);
    } catch {
      throw new UsageError(`${display(path)} does not exist.`);
    }
    if (stats.isDirectory()) await walk(path);
    else files.push(path);
  }
  return [...new Set(files)].sort();
}

const isComponent = file => componentExtensions.includes(extname(file).toLowerCase());

/** Source files under the given paths, with the component files that Build Gates cannot compile. */
const findSources = paths => findFiles(paths, path =>
  (supportedExtensions.includes(extname(path)) && !isDeclaration(path)) || isComponent(path));

/**
 * Compile every module that refers to the compile-time API for each
 * resolution. Returns the modules checked and one entry per distinct error,
 * with the targets it failed for. `onCalls` gets the env() calls of each module
 * that compiles.
 */
async function compileSources(files, resolutions, onCalls) {
  const modules = [];
  const failures = new Map();
  for (const file of files) {
    const source = await readFile(file, 'utf8');
    if (!(isComponent(file) ? componentReferencesCompileTime : referencesCompileTime)(source, file)) continue;
    modules.push(file);
    for (const resolution of resolutions) {
      try {
        const calls = [];
        transform(source, { filename: file, resolution, sourceMap: false, onCall: call => calls.push(call) });
        onCalls?.(file, calls);
      } catch (error) {
        if (!(error instanceof BuildGatesError)) throw error;
        const entry = failures.get(error.message) ?? { error, targets: [] };
        entry.targets.push(resolution.target);
        failures.set(error.message, entry);
      }
    }
  }
  return { modules, failures: [...failures.values()] };
}

function printFailures(failures, targets) {
  for (const { error, targets: failed } of failures) {
    const which = failed.length === targets.length ? '' : ` (for ${failed.join(', ')})`;
    complain(`${error.message}${which}`);
  }
}

async function validate(args) {
  const { values, positionals } = parse(args, {
    target: { type: 'string' }, 'all-targets': { type: 'boolean' }, config: { type: 'string' },
  });
  if (values.help) return help('validate [--target <name> | --all-targets] [--config <path>] [--format <format>] [paths...]');
  const resolutions = resolveTargets(values);
  const targets = resolutions.map(({ target }) => target);
  const { configFile } = resolutions[0];
  const paths = positionals.length > 0 ? positionals : ['.'];
  const { modules, failures } = await compileSources(await findSources(paths), resolutions);

  const result = { configFile: dataPath(configFile), targets, modules: modules.map(dataPath) };
  say(`Config: ${display(configFile)}. Targets: ${targets.join(', ')}.`);
  if (modules.length === 0) {
    say(`No module under ${paths.join(', ')} uses ${COMPILE_TIME_SPECIFIER}.`);
    return result;
  }
  if (failures.length > 0) {
    printFailures(failures, targets);
    complain(`${plural(failures.length, 'error', 'errors')} in the ${plural(modules.length, 'module that uses', 'modules that use')} ${COMPILE_TIME_SPECIFIER}.`);
    return { ...result, problems: failures.flatMap(({ error, targets: failed }) => errorProblems(error, { targets: failed })) };
  }
  const all = modules.length === 1 ? 'The 1 module that uses' : `All ${modules.length} modules that use`;
  say(`${all} ${COMPILE_TIME_SPECIFIER} ${modules.length === 1 ? 'compiles' : 'compile'} for ${targets.join(', ')}.`);
  say('This does not run your build or tests: use build-gates test for that.');
  return result;
}

/** Every env() call under the paths, and the environments where it is true (issue #148). */
async function list(args) {
  const { values, positionals } = parse(args, { target: { type: 'string' }, name: { type: 'string' }, config: { type: 'string' } });
  if (values.help) return help('list [--target <name>] [--name <name>] [--config <path>] [--format <format>] [paths...]');
  const { config } = readConfig(values.config);
  const { environments, groups = {} } = config;
  const { target, name } = values;
  // The calls are the same for every target. A target in the environment is for builds, so it filters nothing.
  const resolution = resolveBuildGates({ cli: { target: target ?? environments[0], config: values.config } });
  if (name !== undefined && !environments.includes(name) && !Object.hasOwn(groups, name)) {
    throw new UsageError(`--name ${name} is not a configured environment or group. Configured: ${[...environments, ...Object.keys(groups)].join(', ')}.`);
  }
  const paths = positionals.length > 0 ? positionals : ['.'];
  const gates = [];
  const { modules, failures } = await compileSources(await findSources(paths), [resolution],
    (file, calls) => gates.push(...calls.sort((a, b) => a.line - b.line || a.column - b.column).map(call => ({ file, ...call }))));
  const shown = gates.filter(gate => (target === undefined || gate.environments.includes(target)) && (name === undefined || gate.names.includes(name)));

  const { configFile } = resolution;
  say(`Config: ${display(configFile)}. Environments: ${environments.join(', ')}.`);
  let last;
  for (const { file, line, column, names, environments: where } of shown) {
    if (file !== last) say(`\n${display(file)}`);
    last = file;
    say(`  ${`${line}:${column}`.padEnd(8)}env(${names.map(item => `'${item}'`).join(', ')})  ${where.length === environments.length ? 'true for every environment' : `true for ${where.join(', ')}`}`);
  }
  const always = shown.filter(gate => gate.environments.length === environments.length).length;
  const filtered = shown.length === gates.length ? '' : ` of ${gates.length}`;
  say(`\n${shown.length}${filtered} env() ${shown.length === 1 && !filtered ? 'call' : 'calls'} in ${plural(new Set(shown.map(({ file }) => file)).size, 'module', 'modules')}.${
    always > 0 ? ` ${always} ${always === 1 ? 'is' : 'are'} true for every environment, so nothing is gated there.` : ''}`);
  if (failures.length > 0) {
    printFailures(failures, [resolution.target]);
    complain(`The list leaves out ${plural(new Set(failures.map(({ error }) => error.file)).size, 'module that does', 'modules that do')} not compile.`);
  }
  return { configFile: dataPath(configFile), environments, modules: modules.map(dataPath), gates: shown.map(gate => ({ ...gate, file: dataPath(gate.file) })),
    problems: failures.flatMap(({ error }) => errorProblems(error)) };
}

/** The lines that differ between two texts, as a unified diff without its header. */
function diffLines(before, after) {
  const [a, b] = [before, after].map(text => text.split('\n'));
  let first = 0;
  while (first < Math.min(a.length, b.length) && a[first] === b[first]) first += 1;
  let last = 0;
  while (last < Math.min(a.length, b.length) - first && a[a.length - 1 - last] === b[b.length - 1 - last]) last += 1;
  const [from, to] = [a.slice(first, a.length - last), b.slice(first, b.length - last)];
  // The longest common subsequence. Two very long and different texts show as one change.
  const lines = [];
  if (from.length * to.length > 4e6) lines.push(...from.map(line => ['-', line]), ...to.map(line => ['+', line]));
  else {
    const width = to.length + 1;
    const common = new Uint32Array((from.length + 1) * width);
    for (let i = from.length - 1; i >= 0; i -= 1) {
      for (let j = to.length - 1; j >= 0; j -= 1) {
        common[i * width + j] = from[i] === to[j] ? common[(i + 1) * width + j + 1] + 1 : Math.max(common[(i + 1) * width + j], common[i * width + j + 1]);
      }
    }
    for (let i = 0, j = 0; i < from.length || j < to.length;) {
      if (i < from.length && j < to.length && from[i] === to[j]) {
        lines.push([' ', from[i]]);
        i += 1;
        j += 1;
      } else if (j >= to.length || (i < from.length && common[(i + 1) * width + j] >= common[i * width + j + 1])) lines.push(['-', from[i++]]);
      else lines.push(['+', to[j++]]);
    }
  }
  const context = 2;
  const all = [...a.slice(Math.max(0, first - context), first).map(line => [' ', line]), ...lines, ...a.slice(a.length - last).slice(0, context).map(line => [' ', line])];
  const near = all.map((_, index) => all.slice(Math.max(0, index - context), index + context + 1).some(([mark]) => mark !== ' '));
  let line = Math.max(0, first - context) + 1;
  const printed = [];
  all.forEach(([mark, text], index) => {
    if (near[index]) {
      if (!near[index - 1]) printed.push(`@@ line ${line} @@`);
      printed.push(`${mark}${text}`);
    }
    if (mark !== '+') line += 1;
  });
  return printed.join('\n');
}

/** Take a finished environment or group out of the sources: a diff, or with --write the change. */
async function retireName(args) {
  const { values, positionals } = parse(args, { as: { type: 'string' }, write: { type: 'boolean' }, config: { type: 'string' } });
  if (values.help) return help('retire <name> [--as <true|false>] [--write] [--config <path>] [--format <format>] [paths...]');
  const [name, ...given] = positionals;
  if (name === undefined) throw new UsageError('Name the environment or group to retire: build-gates retire <name> [paths...].');
  const { config } = readConfig(values.config);
  const { environments, groups = {} } = config;
  const isEnvironment = environments.includes(name);
  if (!isEnvironment && !Object.hasOwn(groups, name)) {
    throw new UsageError(`${name} is not a configured environment or group. Configured: ${[...environments, ...Object.keys(groups)].join(', ')}. Run retire before you take the name out of the config.`);
  }
  if (values.as !== undefined && values.as !== 'true' && values.as !== 'false') throw new UsageError('--as is true or false.');
  if (values.as === undefined && !isEnvironment) {
    throw new UsageError(`${name} is a group. Say what is left of its gates: --as true if their code now ships everywhere, or --as false if it ships nowhere.`);
  }
  const value = values.as === 'true';
  if (isEnvironment && environments.length === 1) throw new UsageError(`${name} is the only environment.`);
  // Without the environment, a group of it alone names nothing.
  const emptied = isEnvironment && !value ? Object.keys(groups).filter(group => groups[group].every(member => member === name)) : [];
  const names = new Set([name, ...emptied]);

  const resolution = resolveBuildGates({ cli: { target: environments[0], config: values.config } });
  const paths = given.length > 0 ? given : ['.'];
  const { modules, failures } = await compileSources(await findSources(paths), [resolution]);
  const { configFile } = resolution;
  if (failures.length > 0) {
    printFailures(failures, [resolution.target]);
    complain('Nothing was changed: every module has to compile first.');
    return { configFile: dataPath(configFile), written: false, files: [], problems: failures.flatMap(({ error }) => errorProblems(error)) };
  }
  const changes = [];
  for (const file of modules) {
    const source = await readFile(file, 'utf8');
    const change = retire(source, { filename: file, resolution, names, value });
    if (change) changes.push({ file, source, ...change });
  }
  say(`${name} is ${value ? 'true' : 'false'} from now on.${emptied.length > 0 ? ` So is ${emptied.join(', ')}, which has no other environment.` : ''}`);
  for (const { file, source, code } of changes) {
    if (values.write) await writeFile(file, code);
    say(values.write ? `Changed ${display(file)}` : `\n${display(file)}\n${diffLines(source, code)}`);
  }
  const calls = changes.reduce((sum, change) => sum + change.calls, 0);
  say(`\n${plural(calls, 'env() call', 'env() calls')} in ${plural(changes.length, 'module', 'modules')} ${calls === 1 ? 'names' : 'name'} it.${
    changes.length === 0 ? '' : values.write ? '' : ' Nothing was written: pass --write to change the files.'}`);
  const left = changes.flatMap(change => change.left.map(place => ({ file: change.file, ...place })));
  if (left.length > 0) {
    say(`\nLook at ${left.length === 1 ? 'this one' : `these ${left.length}`} yourself: the call is replaced with its value, and the code around it stays.`);
    for (const { file, line, column, value: constant } of left) say(`  ${display(file)}:${line}:${column}  ${constant}`);
  }
  if (changes.length > 0) say('\nThen run your linter for imports and variables that nothing uses any more, your formatter, and your tests.');
  const inGroups = Object.keys(groups).filter(group => !names.has(group) && groups[group].includes(name));
  if (!isEnvironment || !value) {
    say(`Last, take ${[...names].join(', ')} out of ${display(configFile)}${inGroups.length > 0 ? `, and out of ${plural(inGroups.length, 'the group', 'the groups').slice(2)} ${inGroups.join(', ')}` : ''}.`);
  }
  return {
    configFile: dataPath(configFile), written: Boolean(values.write), names: [...names], value,
    files: changes.map(change => ({ file: dataPath(change.file), calls: change.calls })), left: left.map(place => ({ ...place, file: dataPath(place.file) })), problems: [],
  };
}

/**
 * Run a command with the target set; resolves to its exit description, or null
 * on success, and whether it started. With --format json, its stdout goes to
 * stderr, so that stdout holds only the JSON document.
 *
 * On Windows, npm and package bins are .cmd files, which Node starts only
 * through a shell. cross-spawn finds them and quotes the arguments for it.
 */
function runFor(command, commandArgs, env) {
  return new Promise(done => {
    let child;
    try {
      child = spawn(command, commandArgs, { stdio: ['inherit', format === 'json' ? 2 : 'inherit', 'inherit'], env });
    } catch (error) {
      // cross-spawn throws for what it can't pass on safely, such as a line break to a .cmd file.
      done({ started: false, failure: error.message });
      return;
    }
    child.on('error', error => done({ started: false, failure: error.code === 'ENOENT' ? `${command} was not found` : error.message }));
    child.on('exit', (code, signal) => done({ started: true, failure: code === 0 ? null : signal ? `killed by ${signal}` : `exit code ${code}` }));
  });
}

async function test(args) {
  const split = args.indexOf('--');
  const [command, ...commandArgs] = split < 0 ? [] : args.slice(split + 1);
  const { values, positionals } = parse(split < 0 ? args : args.slice(0, split), {
    target: { type: 'string', multiple: true }, 'all-targets': { type: 'boolean' }, config: { type: 'string' },
  });
  if (values.help) return help('test [--target <name>]... [--all-targets] [--config <path>] [--format <format>] -- <command> [args...]');
  if (positionals.length > 0) throw new UsageError(`Put the command after --: build-gates test -- ${positionals.join(' ')}`);
  if (!command) throw new UsageError('build-gates test needs a command after --.');
  const resolutions = resolveTargets(values);
  const config = values.config === undefined ? {} : { [CLI_CONFIG_ENV_VAR]: resolutions[0].configFile };

  const results = [];
  for (const { target } of resolutions) {
    (format === 'json' ? console.error : console.log)(`\nbuild-gates test: ${target}: ${[command, ...commandArgs].join(' ')}`);
    // The CLI variable outranks the adapter target option in the host, as
    // --target does in-process. BUILD_GATES_TARGET is for the command's own use.
    const env = { ...process.env, ...config, [CLI_TARGET_ENV_VAR]: target, [TARGET_ENV_VAR]: target };
    results.push({ target, ...await runFor(command, commandArgs, env) });
  }

  say('\nbuild-gates test results:');
  for (const { target, failure } of results) say(`  ${target}: ${failure ? `failed (${failure})` : 'passed'}`);
  const failed = results.filter(({ failure }) => failure).length;
  say(failed === 0 ? `Passed for every target.` : `Failed for ${failed} of ${results.length} targets.`);
  return {
    results: results.map(({ target, failure }) => ({ target, passed: failure === null, failure: failure ?? undefined })),
    problems: results.filter(({ failure }) => failure)
      .map(({ target, failure }) => ({ message: `The command failed: ${failure}`, targets: [target] })),
    // A command that cannot start says nothing about the target.
    ...(results.some(({ started }) => !started) && { exitCode: exitCodes.NOT_RUN }),
  };
}

/** The package.json of an installed package, found from the working directory. */
function findPackage(name) {
  // Resolve through the package manager's resolver, so it also works under
  // Yarn Plug'n'Play, which has no node_modules (issue #79).
  const require = createRequire(join(process.cwd(), 'package.json'));
  const read = file => JSON.parse(readFileSync(file, 'utf8'));
  try {
    return read(require.resolve(`${name}/package.json`));
  } catch {
    // A package whose exports hide package.json: walk up from its entry.
  }
  try {
    for (let dir = dirname(require.resolve(name)); dirname(dir) !== dir; dir = dirname(dir)) {
      const file = join(dir, 'package.json');
      if (existsSync(file) && read(file).name === name) return read(file);
    }
  } catch {
    // Not installed, or no entry to resolve.
  }
  for (const dir of require.resolve.paths(name) ?? []) {
    const file = join(dir, name, 'package.json');
    if (existsSync(file)) return read(file);
  }
  return undefined;
}

const numbers = version => version.split(/[-+]/, 1)[0].split('.').map(Number);

/**
 * Whether a version satisfies a caret range, or any caret range of a `||`
 * union such as ESLint's; undefined for other ranges.
 */
function inCaretRange(version, range) {
  const alternatives = range.split('||').map(part => inSingleCaretRange(version, part.trim()));
  if (alternatives.includes(true)) return true;
  return alternatives.includes(undefined) ? undefined : false;
}

function inSingleCaretRange(version, range) {
  const match = /^\^(\d+)\.(\d+)\.(\d+)$/.exec(range);
  if (!match) return undefined;
  const [major, minor, patch] = match.slice(1).map(Number);
  const [vMajor, vMinor, vPatch] = numbers(version);
  if (vMajor !== major || (major === 0 && vMinor !== minor)) return false;
  return vMinor > minor || (vMinor === minor && vPatch >= patch);
}

const hostConfigs = {
  webpack: { subpath: 'build-gates/webpack', files: ['webpack.config'] },
  // Rspack runs the Webpack plugin.
  '@rspack/core': { subpath: 'build-gates/webpack', files: ['rspack.config'] },
  rollup: { subpath: 'build-gates/rollup', files: ['rollup.config'] },
  vite: { subpath: 'build-gates/vite', files: ['vite.config', 'vitest.config'] },
  // Vitest runs the Vite plugin from either config.
  vitest: { subpath: 'build-gates/vite', files: ['vitest.config', 'vite.config'] },
  jest: { subpath: 'build-gates/jest', files: ['jest.config'], packageKey: 'jest' },
  esbuild: { subpath: 'build-gates/esbuild', files: [] },
  // The ESLint plugin is optional: a config without it is not a problem.
  eslint: { subpath: 'build-gates/eslint', files: ['eslint.config'], optional: true },
};
const configExtensions = ['.js', '.mjs', '.cjs', '.ts', '.mts', '.cts', '.json'];

function checkAdapter(host) {
  if (!Object.hasOwn(hostConfigs, host)) return { status: 'skip', detail: `no ${host} adapter to check` };
  const { subpath, files, packageKey, optional } = hostConfigs[host];
  const found = files.flatMap(base => configExtensions.map(ext => `${base}${ext}`)).filter(file => existsSync(file));
  const sources = found.map(file => ({ name: file, text: readFileSync(file, 'utf8') }));
  if (packageKey && existsSync('package.json')) {
    const value = JSON.parse(readFileSync('package.json', 'utf8'))[packageKey];
    if (value !== undefined) sources.push({ name: `package.json "${packageKey}"`, text: JSON.stringify(value) });
  }
  if (sources.length === 0) {
    return { status: 'skip', detail: `no ${host} config file here to inspect` };
  }
  const missing = sources.filter(({ text }) => !text.includes(subpath)).map(({ name }) => name);
  if (missing.length === 0) return { status: 'ok', detail: `${sources.map(({ name }) => name).join(', ')} uses ${subpath}` };
  if (optional) return { status: 'skip', detail: `${missing.join(', ')} does not use the optional ${subpath}` };
  return { status: 'warn', detail: `${missing.join(', ')} does not mention ${subpath} (a text search)` };
}

function checkTypeScript() {
  const tsconfig = resolve('tsconfig.json');
  if (!existsSync(tsconfig)) return { status: 'skip', detail: 'no tsconfig.json here' };
  let ts;
  try {
    ts = createRequire(tsconfig)('typescript');
  } catch {
    return { status: 'skip', detail: 'typescript is not installed' };
  }
  // TypeScript 7 has no JavaScript compiler API.
  if (typeof ts.readConfigFile !== 'function') return checkTypeScriptCli(tsconfig, ts.version);
  const { config, error } = ts.readConfigFile(tsconfig, ts.sys.readFile);
  if (error) return { status: 'fail', detail: ts.flattenDiagnosticMessageText(error.messageText, ' ') };
  const { options } = ts.parseJsonConfigFileContent(config, ts.sys, dirname(tsconfig));
  const { resolvedModule } = ts.resolveModuleName(COMPILE_TIME_SPECIFIER, join(dirname(tsconfig), 'index.ts'), options, ts.sys);
  if (resolvedModule?.resolvedFileName.endsWith('compile-time.d.ts')) {
    return { status: 'ok', detail: `TypeScript ${ts.version} resolves ${COMPILE_TIME_SPECIFIER}` };
  }
  return {
    status: 'fail',
    detail: `TypeScript ${ts.version} cannot resolve ${COMPILE_TIME_SPECIFIER} with tsconfig.json; ` +
      'set moduleResolution to bundler, node16 or nodenext',
  };
}

/**
 * The TypeScript 7 check, which has no JavaScript compiler API, through the
 * project's own tsc. `--listFilesOnly` loads the config, reporting its errors,
 * and lists the files the project's imports resolve to, without type-checking.
 * It reports no error for an import it cannot resolve, so a listed source that
 * imports build-gates/compile-time without its declarations in the list
 * fails. If no source imports it yet, the check can only read the effective
 * moduleResolution: every mode TypeScript 7 accepts resolves package exports.
 */
function referencesFile(file) {
  try {
    return referencesCompileTime(readFileSync(file, 'utf8'), file);
  } catch {
    return false;
  }
}

function checkTypeScriptCli(tsconfig, version) {
  const label = `TypeScript ${version}`;
  let tsc;
  try {
    tsc = join(dirname(createRequire(tsconfig).resolve('typescript/package.json')), 'bin/tsc');
  } catch (error) {
    return { status: 'skip', detail: `${label}: cannot find tsc (${error.message})` };
  }
  const run = args => spawnSync(process.execPath, [tsc, ...args, '-p', tsconfig],
    { cwd: dirname(tsconfig), encoding: 'utf8', timeout: 60_000, maxBuffer: 256 * 1024 * 1024 });

  const files = run(['--listFilesOnly']);
  if (files.error) return { status: 'skip', detail: `${label}: tsc failed: ${files.error.message}` };
  const output = `${files.stdout}${files.stderr}`;
  const [configError] = output.match(/error TS\d+:.*/) ?? [];
  if (configError) return { status: 'fail', detail: `${label}: ${configError}` };
  if (files.status !== 0) return { status: 'skip', detail: `${label}: tsc --listFilesOnly exited with ${files.status}` };
  const listed = files.stdout.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
  if (listed.some(file => /[\\/]build-gates[\\/]compile-time\.d\.ts$/.test(file))) {
    return { status: 'ok', detail: `${label} resolves ${COMPILE_TIME_SPECIFIER} (from tsc --listFilesOnly)` };
  }
  const importer = listed.find(file => !/[\\/]node_modules[\\/]/.test(file) && !isDeclaration(file)
    && supportedExtensions.includes(extname(file)) && referencesFile(file));
  if (importer) {
    return {
      status: 'fail',
      detail: `${label} cannot resolve ${COMPILE_TIME_SPECIFIER}, which ${display(importer)} imports, ` +
        'with tsconfig.json; check moduleResolution, paths, and moduleSuffixes',
    };
  }

  const config = run(['--showConfig']);
  let options;
  try {
    if (config.error) throw config.error;
    if (config.status !== 0) throw new Error(`exited with ${config.status}`);
    options = JSON.parse(config.stdout).compilerOptions ?? {};
  } catch (error) {
    return { status: 'skip', detail: `${label}: tsc --showConfig failed: ${error.message}` };
  }
  const mode = String(options.moduleResolution ?? 'bundler').toLowerCase();
  return {
    status: 'ok',
    detail: `${label} uses moduleResolution ${mode}, which resolves ${COMPILE_TIME_SPECIFIER}; ` +
      'no source imports it yet, so this is read from the config, not resolved',
  };
}

/** The nearest directory from `start` up that `accept` returns true for. */
function findUpDir(start, accept) {
  for (let dir = resolve(start); ; dir = dirname(dir)) {
    if (accept(dir)) return dir;
    if (dirname(dir) === dir) return undefined;
  }
}

/** The repository the working directory is in, if `file` is outside it. */
function repositoryWithout(file) {
  const repository = findUpDir(process.cwd(), dir => existsSync(join(dir, '.git')));
  return repository && relative(repository, file).startsWith('..') ? repository : undefined;
}

/** The config and the local files it imports. */
async function configFiles(configFile) {
  try {
    return (await loadConfigGraph(locateConfig({ cli: { config: configFile } }))).dependencies;
  } catch {
    // The config loaded before; a fresh load that fails leaves the config alone.
    return [configFile];
  }
}

/** Every check of the project's setup, each { name, status, detail, problems }. */
async function checkSetup(values = {}) {
  const checks = [];
  const report = (name, { status, detail, problems }) => checks.push({ name, status, detail, problems });

  let config;
  let configFile;
  try {
    ({ config, file: configFile } = readConfig(values.config));
    const groups = Object.entries(config.groups ?? {}).map(([name, members]) => `${name} (${members.join(', ')})`);
    const summary = `${display(configFile)}: ${config.environments.join(', ')}${groups.length ? `; groups ${groups.join(', ')}` : ''}`;
    // Discovery walks to the filesystem root (ADR 0002), so a project without
    // a config of its own uses one above it, even outside its repository (#81).
    const repository = repositoryWithout(configFile);
    const named = values.config !== undefined || Boolean(process.env[CLI_CONFIG_ENV_VAR]);
    report('config', !named && repository
      ? {
        status: 'warn',
        detail: `${summary}\nThis config is outside the repository at ${repository}: no config was found ` +
          'inside it, so the search went on to the directories above. Add a config to the project, or name ' +
          'this one with the config option or --config if it is meant.',
      }
      : { status: 'ok', detail: summary });
  } catch (error) {
    if (!(error instanceof BuildGatesError)) throw error;
    report('config', { status: 'fail', detail: error.message, problems: errorProblems(error) });
  }

  let target;
  const selected = selectTarget({ cli: values.target });
  if (!config) {
    report('target', { status: 'skip', detail: 'needs a valid config' });
  } else if (!selected) {
    report('target', {
      status: 'warn',
      detail: `none from --target or ${TARGET_ENV_VAR}. Builds and tests fail without a target unless ` +
        "an adapter's target option sets one, which doctor cannot see",
    });
  } else {
    try {
      ({ target } = resolveTarget(config, { cli: values.target }));
      report('target', { status: 'ok', detail: `${target}, from ${selected.source === 'env' ? TARGET_ENV_VAR : '--target'}` });
    } catch (error) {
      if (!(error instanceof BuildGatesError)) throw error;
      report('target', { status: 'fail', detail: error.message, problems: errorProblems(error) });
    }
  }

  const hosts = Object.entries(pkg.peerDependencies)
    .map(([name, range]) => ({ name, range, installed: findPackage(name) }))
    .filter(({ installed }) => installed);
  if (hosts.length === 0) {
    report('hosts', { status: 'warn', detail: `no supported host installed: ${Object.keys(pkg.peerDependencies).join(', ')}` });
  }
  for (const { name, range, installed: { version } } of hosts) {
    const supported = inCaretRange(version, range);
    report(name, supported
      ? { status: 'ok', detail: `${name} ${version}, in the tested range ${range}` }
      : { status: 'warn', detail: `${name} ${version} is outside the tested range ${range}` });
    report(`${name} adapter`, checkAdapter(name));
  }

  report('typescript', checkTypeScript());

  // Issue #62: a task runner's cache inputs must cover the config and the
  // files it imports, or the runner restores a build under the old config.
  if (config) {
    const dependencies = await configFiles(configFile);
    for (const { name, ...result } of checkRunnerInputs(process.cwd(), configFile, dependencies)) report(name, result);
  }

  // ADR 0016: a workspace library built on its own is fixed to one target.
  const libraries = checkWorkspaceLibraries(process.cwd());
  if (libraries) report('workspace libraries', libraries);

  if (config) {
    const name = target ?? config.environments[0];
    // Compiler diagnostics do not depend on which target is selected.
    const resolution = resolveBuildGates({ cli: { target: name, config: configFile } });
    const { modules, failures } = await compileSources(await findSources(['.']), [resolution]);
    report('sources', failures.length > 0
      ? { status: 'fail', detail: failures.map(({ error }) => error.message).join('\n'), problems: failures.flatMap(({ error }) => errorProblems(error)) }
      : { status: 'ok', detail: `${plural(modules.length, 'module uses', 'modules use')} ${COMPILE_TIME_SPECIFIER} and ${modules.length === 1 ? 'compiles' : 'compile'}` });
  } else {
    report('sources', { status: 'skip', detail: 'needs a valid config' });
  }
  return checks;
}

/** The checks with a status, as the problems or warnings of a result. */
const withStatus = (checks, wanted) => checks.filter(({ status }) => status === wanted)
  .flatMap(({ name, detail, problems }) => (problems ?? [{ message: detail }]).map(problem => ({ check: name, ...problem })));

function printChecks(checks) {
  const width = Math.max(...checks.map(({ name }) => name.length));
  for (const { name, status, detail } of checks) {
    const [first, ...more] = detail.split('\n');
    say(`${status.padEnd(4)}  ${name.padEnd(width)}  ${first}`);
    for (const line of more) say(`${' '.repeat(width + 8)}${line}`);
  }
}

async function doctor(args) {
  const { values, positionals } = parse(args, { target: { type: 'string' }, config: { type: 'string' } });
  if (values.help) return help('doctor [--target <name>] [--config <path>] [--format <format>]');
  if (positionals.length > 0) throw new UsageError('build-gates doctor takes no paths.');
  const checks = await checkSetup(values);
  printChecks(checks);
  say([
    '',
    `doctor checks setup; it is not a safeguard. A build or test run that reaches ${COMPILE_TIME_SPECIFIER}`,
    'without an adapter fails on its own. Not checked: that each build applies the adapter to every module,',
    'aliases and externals, and build and test results: run build-gates test --all-targets -- <command>.',
  ].join('\n'));
  return {
    checks: checks.map(({ name, status, detail }) => ({ name, status, detail })),
    problems: withStatus(checks, 'fail'),
    warnings: withStatus(checks, 'warn'),
  };
}

/** The config that builds here would use now, or undefined: one outside the repository is another project's. */
function existingConfig() {
  try {
    const { file, config } = readConfig();
    return repositoryWithout(file) ? undefined : { file, config };
  } catch (error) {
    if (error instanceof BuildGatesError && error.code === codes.CONFIG_NOT_FOUND) return undefined;
    throw error;
  }
}

/** The names from --environments, or from a person at a terminal. */
async function askForEnvironments(given) {
  let answer = given;
  if (answer === undefined) {
    if (!process.stdin.isTTY || !process.stdout.isTTY || format !== 'text') {
      throw new UsageError('build-gates init needs --environments, such as --environments dev,qa,prod.');
    }
    const terminal = createInterface({ input: process.stdin, output: process.stdout });
    // Ctrl+C or Ctrl+D closes it without an answer.
    const closed = new Promise(done => { terminal.once('close', () => done('')); });
    answer = await Promise.race([terminal.question('Environments, separated by commas (such as dev, qa, prod): '), closed]);
    terminal.close();
  }
  const names = answer.split(',').map(name => name.trim()).filter(Boolean);
  if (names.length === 0) throw new UsageError('build-gates init needs at least one environment name.');
  return validateConfig({ environments: names }).environments;
}

async function init(args) {
  const { values, positionals } = parse(args, { environments: { type: 'string' } });
  if (values.help) return help('init [--environments <name,name,...>] [--format <format>]');
  if (positionals.length > 0) throw new UsageError('build-gates init takes no paths. Name environments with --environments.');
  const cwd = process.cwd();
  let existing = existingConfig();
  // A config above this directory is shared. Naming environments asks for one here.
  if (existing && values.environments !== undefined && dirname(existing.file) !== cwd) existing = undefined;
  let { file: configFile, config } = existing ?? {};
  if (existing) {
    if (values.environments !== undefined && !sameList(await askForEnvironments(values.environments), config.environments)) {
      throw new NotRunError(`${display(configFile)} already lists ${config.environments.join(', ')}. init changes no existing file: edit it instead.`);
    }
    say(`Using ${display(configFile)}: ${config.environments.join(', ')}.`);
  } else {
    const environments = await askForEnvironments(values.environments);
    const { name, text } = newConfig(cwd, environments);
    configFile = join(cwd, name);
    // wx: never over a file that appeared in the meantime.
    await writeFile(configFile, text, { flag: 'wx' });
    config = { environments };
    say(`Wrote ${name}: ${environments.join(', ')}.`);
  }

  const { steps, done } = adapterSteps(cwd, findUpDir(cwd, dir => existsSync(join(dir, '.git'))));
  const checks = await checkSetup();
  const covered = name => checks.some(check => check.name === name && check.status === 'ok');
  const runners = runnerSteps(cwd, await configFiles(configFile)).filter(({ check }) => !covered(check));
  for (const { tool, file } of done) say(`${file} has the plugin for ${tool}.`);
  if (steps.length === 0 && done.length === 0) {
    say('\nNo supported build or test tool is in package.json. See https://github.com/gooptaa/build-gates/blob/main/docs/guide/setup.md');
  }
  for (const { tool, file, exists, code, note } of [...steps, ...runners]) {
    const where = file ? `${exists ? 'add this to' : 'create'} ${file}` : tool === 'Nx' ? 'add this to project.json or nx.json' : 'add this to your build script';
    say(`\n${tool}: ${where}\n\n${code.replace(/^(?=.)/gm, '    ')}${note ? `\n\n${note}` : ''}`);
  }

  // What the steps above don't already say.
  const stepped = /^(?:target|hosts|.* adapter)$/;
  const isStep = name => stepped.test(name) || runners.some(({ check, complete }) => check === name && complete);
  const found = checks.filter(({ name, status }) => (status === 'fail' || status === 'warn') && !isStep(name));
  if (found.length > 0) {
    say('\nbuild-gates doctor also found:\n');
    printChecks(found);
  }
  const [first] = config.environments;
  say(`\nThen set BUILD_GATES_TARGET to the environment to build, such as ${first}, use env(${JSON.stringify(first)}) in a module, ` +
    'and check the setup with: npx build-gates doctor');
  return {
    configFile: dataPath(configFile), created: !existing, environments: [...config.environments],
    steps: [...steps, ...runners].map(({ tool, file, code, note }) => ({ tool, file, code, note })),
    problems: withStatus(found, 'fail'), warnings: withStatus(found, 'warn'),
  };
}

function help(synopsis) {
  console.log(synopsis ? `Usage: build-gates ${synopsis}\n\nRun build-gates --help for every command.` : usage);
  return undefined;
}

const sameList = (a, b) => Array.isArray(a) && a.length === b.length && a.every((item, index) => item === b[index]);

/** The records of files beside a manifest that were compiled for another target or config than it names (#164). */
const leftovers = (manifest, dir) => manifestRecords(manifest)
  .filter(({ stamp }) => stamp !== targetStamp(manifest))
  .map(record => ({ ...record, outputs: record.outputs.filter(output => existsSync(resolve(dir, output))) }))
  .filter(({ outputs }) => outputs.length > 0);

/** Check a build's manifest against the current config and, if one is selected, the target. */
async function verifyManifest(file, values) {
  let text;
  try {
    text = await readFile(file, 'utf8');
  } catch (error) {
    throw new NotRunError(`${display(file)}: ${error.code === 'ENOENT' ? 'no such file' : error.message}.`);
  }
  let manifest;
  try {
    manifest = JSON.parse(text);
  } catch (error) {
    complain(`${display(file)}: not a manifest: ${error.message}.`);
    return { manifestFile: dataPath(file), problems: [{ kind: 'manifest', message: `not a manifest: ${error.message}`, file }] };
  }
  const { file: configFile, config } = readConfig(values.config);
  const selected = selectTarget({ cli: values.target });
  const expected = selected ? resolveTarget(config, { cli: values.target }).target : undefined;
  const problems = [];
  const problem = (kind, message) => problems.push({ kind, message, file });
  if (manifest?.tool !== 'build-gates' || manifest.schemaVersion !== 1) {
    problem('manifest', 'it is not a Build Gates manifest with schemaVersion 1');
  } else {
    if (manifest.configDigest !== configDigest(config) || !sameList(manifest.environments, config.environments)) {
      problem('config', `it was built with a different config than ${display(configFile)}`);
    }
    if (!config.environments.includes(manifest.target)) {
      problem('target', `its target ${JSON.stringify(manifest.target)} is not a configured environment`);
    } else if (expected !== undefined && manifest.target !== expected) {
      problem('target', `its target is ${manifest.target}, not ${expected}`);
    }
    for (const { target, outputs } of leftovers(manifest, dirname(file))) {
      problem('leftover', `${outputs.join(', ')} beside it ${outputs.length === 1 ? 'was' : 'were'} compiled for ${target}`
        + `${target === manifest.target ? ' under another config' : ''} by an earlier build`);
    }
  }
  const result = {
    manifestFile: dataPath(file), configFile: dataPath(configFile), expectedTarget: expected,
    target: typeof manifest?.target === 'string' ? manifest.target : undefined,
  };
  if (problems.length > 0) {
    complain(`${display(file)} does not match: ${problems.map(({ message }) => message).join('; ')}.`);
    return { ...result, problems };
  }
  const checked = expected === undefined ? 'the config (no target selected to compare)' : `the config and target ${expected}`;
  // Where the build found its config (issue #81), relative to its working directory.
  const from = typeof manifest.configFile === 'string' ? ` Built with the config ${manifest.configFile}.` : '';
  say(`${display(file)}: built for ${manifest.target}; matches ${checked}.${from}`);
  return result;
}

async function report(args) {
  const { values, positionals } = parse(args, {
    target: { type: 'string' }, config: { type: 'string' }, 'source-revision': { type: 'string' },
    output: { type: 'string' }, verify: { type: 'string' },
  });
  if (values.help) {
    return help('report [--target <name>] [--config <path>] [--source-revision <rev>] [--output <file>]\n' +
      '       build-gates report --verify <file> [--target <name>] [--config <path>] [--format <format>]');
  }
  if (positionals.length > 0) throw new UsageError('build-gates report takes no paths.');
  if (values.verify !== undefined) {
    if (values.output !== undefined || values['source-revision'] !== undefined) {
      throw new UsageError('--verify does not take --output or --source-revision.');
    }
    return verifyManifest(resolve(values.verify), values);
  }
  if (values.format !== undefined) throw new UsageError('report prints the manifest, which is JSON: --format needs --verify.');
  if (values['source-revision'] === '') throw new UsageError('--source-revision must not be empty.');
  const resolution = resolveBuildGates({ cli: { target: values.target, config: values.config } });
  const text = serializeManifest(createManifest(resolution, { sourceRevision: values['source-revision'], cwd: process.cwd() }));
  if (values.output === undefined) {
    process.stdout.write(text);
    return undefined;
  }
  const output = resolve(values.output);
  await mkdir(dirname(output), { recursive: true });
  await writeFile(output, text);
  console.log(`Wrote ${display(output)} for ${resolution.target}.`);
  return undefined;
}

const outputExtensions = ['.js', '.mjs', '.cjs', '.html', '.htm'];
const inlineMap = /sourceMappingURL=data:application\/json;(?:charset=[^;,]+;)?base64,([A-Za-z0-9+/=]+)/g;

const isOutput = path => outputExtensions.includes(extname(path)) || path.endsWith('.map');

/** The 1-based { line, column } of each occurrence of `text` in `source`. */
function positions(source, text) {
  const found = [];
  for (let index = source.indexOf(text); index >= 0; index = source.indexOf(text, index + text.length)) {
    const before = source.slice(0, index);
    const lineStart = before.lastIndexOf('\n') + 1;
    found.push({ line: before.split('\n').length, column: index - lineStart + 1 });
  }
  return found;
}

/**
 * Where `needle` occurs in a file's bytes, decompressing .gz, .br and .zst files:
 * line and column in a text file, a byte offset in a binary one. Undefined if
 * a compressed file cannot be decompressed.
 */
function bytePositions(file, bytes, needle) {
  let data = bytes;
  try {
    if (file.endsWith('.gz')) data = gunzipSync(bytes);
    else if (file.endsWith('.br')) data = brotliDecompressSync(bytes);
    else if (file.endsWith('.zst')) data = decompressZstd(bytes);
  } catch {
    return undefined;
  }
  const found = [];
  for (let index = data.indexOf(needle); index >= 0; index = data.indexOf(needle, index + needle.length)) found.push(index);
  if (found.length === 0) return [];
  // A NUL byte marks a binary file, whose lines mean nothing.
  if (data.includes(0)) return found.map(offset => ({ offset }));
  return positions(data.toString('utf8'), needle.toString('utf8'));
}

/** The sources a source map embeds, including in each section of an indexed map, as { name, content }. */
function embeddedSources(map) {
  if (Array.isArray(map?.sections)) return map.sections.flatMap(section => embeddedSources(section?.map));
  const { sources = [], sourcesContent = [] } = map ?? {};
  if (!Array.isArray(sources) || !Array.isArray(sourcesContent)) return [];
  return sourcesContent.flatMap((content, index) => typeof content === 'string'
    ? [{ name: String(sources[index] ?? `source ${index}`), content }]
    : []);
}

/** The names of the sources a source map embeds that use the compile-time API. */
const gatedSources = map => embeddedSources(map)
  .filter(({ name, content }) => referencesCompileTime(content, name.replace(/[?#].*$/, '')))
  .map(({ name }) => name);

async function scan(args) {
  const { values, positionals } = parse(args, {
    'allow-map-sources': { type: 'boolean' }, forbid: { type: 'string', multiple: true },
    target: { type: 'string' }, config: { type: 'string' },
  });
  if (values.help) return help('scan [--allow-map-sources] [--forbid <text>]... [--target <name> [--config <path>]] [--format <format>] <paths...>');
  if (positionals.length === 0) throw new UsageError('build-gates scan needs the built output to check, such as dist.');
  if (values.config !== undefined && values.target === undefined) {
    throw new UsageError('scan reads the config only to compare stamps with --target; pass --target too.');
  }
  // With --target, every stamp must be the target's under this config (ADR
  // 0016). Not from BUILD_GATES_TARGET: a scan without a config needs none.
  let own;
  if (values.target !== undefined) {
    const resolution = resolveBuildGates({ cli: { target: values.target, config: values.config } });
    own = { target: resolution.target, stamp: targetStamp(resolution) };
  }
  const forbidden = values.forbid ?? [];
  if (forbidden.some(text => text === '')) throw new UsageError('--forbid needs non-empty text.');
  for (const path of positionals) {
    if (forbidden.length === 0 && existsSync(path) && statSync(path).isFile() && !isOutput(path)) {
      throw new UsageError(`${path} is not a .js, .mjs, .cjs, .html, .htm or .map file.`);
    }
  }
  // findFiles keeps a file named as a path whatever its type; with --forbid,
  // such a file that is not a script, HTML or map, such as a .gz, is read below.
  const files = (await findFiles(positionals, isOutput)).filter(isOutput);
  // --forbid names the text, so it reads every file (issue #64): JSON
  // catalogs, CSS, SVG, RSC payloads, .next and other dot directories, and
  // server bundles under node_modules. The checks for the specifier and source
  // maps keep to the output files above.
  const others = forbidden.length === 0 ? []
    : (await findFiles(positionals, () => true, { everything: true })).filter(file => !files.includes(file));
  const unreadable = [];
  const checkMaps = !values['allow-map-sources'];
  /** Each stamp in the output: the files that record it, and the targets its manifests name. */
  const stamps = new Map();
  const record = (stamp, file, target) => {
    const entry = stamps.get(stamp) ?? { files: [], targets: new Set() };
    if (!entry.files.includes(file)) entry.files.push(file);
    if (target !== undefined) entry.targets.add(target);
    stamps.set(stamp, entry);
  };
  // Manifests anywhere under the paths, dot directories and node_modules
  // included: a framework's server output, such as .next/server, has its own.
  for (const file of (await findFiles(positionals, path => basename(path) === 'build-gates.json', { everything: true }))
    .filter(path => basename(path) === 'build-gates.json')) {
    let manifest;
    try {
      manifest = JSON.parse(await readFile(file, 'utf8'));
    } catch {
      continue;
    }
    if (manifest?.tool === 'build-gates' && typeof manifest.stamp === 'string') {
      record(manifest.stamp, file, typeof manifest.target === 'string' ? manifest.target : undefined);
    }
    for (const { stamp, target, outputs } of leftovers(manifest, dirname(file))) {
      for (const output of outputs) record(stamp, resolve(dirname(file), output), target);
    }
  }
  const problems = [];
  const embeds = sources => `embeds the source of ${sources.join(', ')}, which ${sources.length === 1 ? 'uses' : 'use'} ${COMPILE_TIME_SPECIFIER}`;
  /** Problems with a file's parsed source map; `prefix` says which map, if it is not the file. */
  const mapProblems = (map, file, prefix = '') => {
    const found = [];
    const sources = gatedSources(map);
    if (sources.length > 0) found.push({ kind: 'map-source', message: `${prefix}${embeds(sources)}`, file });
    for (const text of forbidden) {
      const names = embeddedSources(map).filter(({ content }) => content.includes(text)).map(({ name }) => name);
      if (names.length > 0) found.push({ kind: 'forbidden-text', message: `${prefix}embeds forbidden text ${JSON.stringify(text)} in the source of ${names.join(', ')}`, file, text });
    }
    return found;
  };
  for (const file of files) {
    const text = await readFile(file, 'utf8');
    if (file.endsWith('.map')) {
      if (!checkMaps) continue;
      let map;
      try {
        map = JSON.parse(text);
      } catch {
        if (text.includes(COMPILE_TIME_SPECIFIER)) problems.push({ kind: 'specifier', message: `is not JSON and contains ${COMPILE_TIME_SPECIFIER}`, file });
        continue;
      }
      problems.push(...mapProblems(map, file));
      continue;
    }
    for (const at of positions(text, COMPILE_TIME_SPECIFIER)) {
      problems.push({ kind: 'specifier', message: `contains ${COMPILE_TIME_SPECIFIER}, which a build with Build Gates never emits`, file, ...at });
    }
    for (const script of /\.html?$/i.test(file) ? inlineScripts(text) : [text]) {
      for (const stamp of stampsIn(script)) record(stamp, file);
    }
    for (const forbiddenText of forbidden) {
      for (const at of positions(text, forbiddenText)) {
        problems.push({ kind: 'forbidden-text', message: `contains forbidden text ${JSON.stringify(forbiddenText)}`, file, ...at, text: forbiddenText });
      }
    }
    if (!checkMaps) continue;
    for (const [, data] of text.matchAll(inlineMap)) {
      let map;
      try {
        map = JSON.parse(Buffer.from(data, 'base64').toString('utf8'));
      } catch {
        continue;
      }
      problems.push(...mapProblems(map, file, 'its inline source map '));
    }
  }

  for (const file of others) {
    const bytes = await readFile(file);
    for (const text of forbidden) {
      const found = bytePositions(file, bytes, Buffer.from(text, 'utf8'));
      if (found === undefined) {
        unreadable.push(file);
        break;
      }
      for (const at of found) problems.push({ kind: 'forbidden-text', message: `contains forbidden text ${JSON.stringify(text)}`, file, ...at, text });
    }
  }

  // The stamps: one target and config per deploy, and with --target, its own.
  const described = stamp => {
    const { targets } = stamps.get(stamp);
    return `${stamp}${targets.size > 0 ? `, for ${[...targets].map(name => JSON.stringify(name)).join(', ')}` : ''}`;
  };
  const foreign = own ? [...stamps.keys()].filter(stamp => stamp !== own.stamp)
    : stamps.size > 1 ? [...stamps.keys()] : [];
  for (const stamp of foreign) {
    for (const file of stamps.get(stamp).files) {
      problems.push({ kind: 'stamp', file, message: own
        ? `compiled by Build Gates for another target or config (${described(stamp)}), not for ${JSON.stringify(own.target)} under this config (${own.stamp})`
        : `compiled by Build Gates with stamp ${described(stamp)}` });
    }
  }
  const mixed = !own && foreign.length > 0;

  const total = files.length + others.length;
  const result = {
    filesScanned: total,
    expectedTarget: own?.target,
    stamps: [...stamps].map(([stamp, { files: from, targets }]) => ({ stamp, targets: [...targets], files: from.map(dataPath) })),
    unreadable: unreadable.map(dataPath),
  };
  const scanned = `${plural(total, 'file', 'files')} under ${positionals.join(', ')}`;
  const notRead = unreadable.length === 0 ? ''
    : ` --forbid could not decompress ${plural(unreadable.length, 'file', 'files')}: ${unreadable.map(display).join(', ')}.`;
  if (problems.length > 0) {
    for (const { file, line, column, offset, message } of problems) {
      const at = line !== undefined ? `:${line}:${column}` : offset !== undefined ? `:byte ${offset}` : '';
      complain(`${display(file)}${at}: ${message}`);
    }
    complain(`${plural(problems.length, 'problem', 'problems')} in ${scanned}.${notRead}`);
    if (checkMaps && problems.some(({ kind }) => kind === 'map-source')) {
      complain('A map with sources publishes code the build removed: leave the sources out, keep the maps private, or pass --allow-map-sources.');
    }
    if (mixed) {
      complain(`The output was compiled for ${stamps.size} targets or configs; one deploy should hold one. Pass --target to name the one you expect.`);
    }
    if (foreign.length > 0) {
      complain('Build every part of a deploy, such as Module Federation remotes, for its target, and compile libraries in each app ' +
        'instead of ahead of time: see "Compile libraries in the app" in the setup guide.');
    }
    return { ...result, problems };
  }
  // Nothing was read, or not everything: that is no answer, not a pass.
  if (total === 0) {
    throw new NotRunError(`No ${forbidden.length === 0 ? '.js, .mjs, .cjs, .html, .htm or .map ' : ''}file under ${positionals.join(', ')}: nothing to scan.`);
  }
  if (unreadable.length > 0) {
    throw new NotRunError(`Scanned ${scanned}.${notRead}`);
  }
  const maps = checkMaps ? `, and no source map embeds a module that uses it` : ' (source maps not checked)';
  const stamped = stamps.size === 0 ? (own ? ' No Build Gates stamp was found.' : '')
    : own ? ` Every Build Gates stamp is ${JSON.stringify(own.target)}'s (${own.stamp}).`
      : ` Every Build Gates stamp is ${described([...stamps.keys()][0])}.`;
  if (forbidden.length === 0) {
    say(`Scanned ${scanned}: no ${COMPILE_TIME_SPECIFIER}${maps}.${stamped}`);
    return result;
  }
  const texts = forbidden.map(text => JSON.stringify(text)).join(', ');
  const outputs = files.length === 0
    ? `None is a .js, .mjs, .cjs, .html, .htm or .map file, so ${COMPILE_TIME_SPECIFIER} and source maps were not checked.`
    : `In the ${plural(files.length, 'output file', 'output files')}: no ${COMPILE_TIME_SPECIFIER}${maps}.`;
  say(`Scanned ${scanned}, including dot directories and node_modules: none contains ${texts}.\n${outputs}${stamped}`);
  return result;
}

const commands = { init, validate, list, retire: retireName, test, doctor, report, scan };

/** The --format given, even when the other arguments are wrong, so that error is reported in it too. */
function requestedFormat(args) {
  const { values } = parseArgs({ args, strict: false, options: { format: { type: 'string' } } });
  if (values.format === undefined || formats.includes(values.format)) return values.format ?? 'text';
  throw new UsageError(`--format is one of ${formats.join(', ')}.`);
}

/** Runs the command. Resolves to what it found, or undefined if it only printed what was asked for. */
async function main([command, ...args]) {
  if (command === undefined || command === '-h' || command === '--help') return help();
  if (command === '-v' || command === '--version') {
    console.log(pkg.version);
    return undefined;
  }
  format = requestedFormat(args);
  if (!Object.hasOwn(commands, command)) throw new UsageError(`Unknown command: ${command}.`);
  return commands[command](args);
}

/** Print a result in the chosen format, and set the exit code. */
function finish(result) {
  process.exitCode = result.exitCode;
  if (format === 'json') process.stdout.write(toJson({ command: process.argv[2], ...result }));
  if (format === 'github') process.stdout.write(toGithub(result));
}

try {
  const result = await main(process.argv.slice(2));
  if (result) finish({ exitCode: result.problems?.length > 0 ? exitCodes.PROBLEMS : exitCodes.OK, ...result });
} catch (error) {
  const known = error instanceof BuildGatesError;
  finish({ exitCode: exitCodes.NOT_RUN, error: known ? errorProblems(error)[0] : { message: error.message } });
  if (error instanceof UsageError) complain(`build-gates: ${error.message}\nRun build-gates --help for usage.`);
  else if (known || error instanceof NotRunError) complain(error.message);
  // A bug, or a file that could not be read: bin.js prints it.
  else throw error;
}
