import { createHash } from 'node:crypto';
import { readFileSync, realpathSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { basename, dirname, extname, join, resolve } from 'node:path';
import { Worker } from 'node:worker_threads';

import { parse } from '@babel/parser';
import traverseModule from '@babel/traverse';

import { BuildGatesError, codes, quoteName } from './diagnostics.js';
import { unsupportedNodeHint } from './node-version.js';

const traverse = traverseModule.default ?? traverseModule;
const asyncHint = 'Config modules are loaded synchronously and cannot use top-level await.';

/** What to do about a config that failed to load with this error code. */
function loadHint(code) {
  if (code === 'ERR_REQUIRE_ASYNC_MODULE') return asyncHint;
  // Only a Node older than the supported ones cannot require() an ES module (issue #143).
  return code === 'ERR_REQUIRE_ESM' ? unsupportedNodeHint() : undefined;
}

/** The package.json key that holds an inline config. */
export const PACKAGE_KEY = 'build-gates';

/** Config file names checked in each directory during discovery. */
export const configFileNames = Object.freeze([
  'build-gates.config.js',
  'build-gates.config.mjs',
  'build-gates.config.cjs',
]);

const allowedKeys = new Set(['environments', 'groups']);
const loadModule = createRequire(import.meta.url);

function isFile(path) {
  try {
    return statSync(path).isFile();
  } catch (error) {
    if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return false;
    throw error;
  }
}

function readPackageJson(file) {
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch (cause) {
    throw new BuildGatesError(codes.CONFIG_LOAD_FAILED,
      `could not read ${basename(file)}: ${cause.message}`, { file, cause });
  }
}

function hasPackageKey(file) {
  if (!isFile(file)) return false;
  const pkg = readPackageJson(file);
  return pkg !== null && typeof pkg === 'object' && Object.hasOwn(pkg, PACKAGE_KEY);
}

/**
 * Locate the config for an invocation.
 *
 * With `configFile`, use that file and skip discovery. Otherwise search `cwd`
 * and then each parent directory. The first directory with a config source
 * wins. More than one source in that directory is an error.
 *
 * @param {{ cwd?: string, configFile?: string }} [options]
 * @returns {{ file: string, kind: 'module' | 'package.json' }}
 */
export function findConfig({ cwd = process.cwd(), configFile } = {}) {
  if (configFile !== undefined) {
    const file = resolve(cwd, configFile);
    if (!isFile(file)) {
      throw new BuildGatesError(codes.CONFIG_NOT_FOUND,
        'the explicitly selected config file does not exist.', { file });
    }
    if (basename(file) === 'package.json') {
      if (!hasPackageKey(file)) {
        throw new BuildGatesError(codes.CONFIG_NOT_FOUND,
          `the selected package.json has no "${PACKAGE_KEY}" key.`, { file });
      }
      return { file, kind: 'package.json' };
    }
    if (!['.js', '.mjs', '.cjs'].includes(extname(file))) {
      throw new BuildGatesError(codes.CONFIG_LOAD_FAILED,
        'a config file must be a .js, .mjs, or .cjs module or a package.json.', { file });
    }
    return { file, kind: 'module' };
  }

  const start = resolve(cwd);
  for (let dir = start; ; dir = dirname(dir)) {
    const found = configFileNames
      .map(name => join(dir, name))
      .filter(isFile)
      .map(file => ({ file, kind: 'module' }));
    const pkg = join(dir, 'package.json');
    if (hasPackageKey(pkg)) found.push({ file: pkg, kind: 'package.json' });

    if (found.length > 1) {
      throw new BuildGatesError(codes.AMBIGUOUS_CONFIG,
        `found more than one config in ${dir}: ${found.map(({ file }) => basename(file)).join(', ')}.`,
        { hint: 'Keep exactly one config source per directory.' });
    }
    if (found.length === 1) return found[0];
    if (dirname(dir) === dir) break;
  }

  throw new BuildGatesError(codes.CONFIG_NOT_FOUND,
    `no config found in ${start} or any parent directory.`,
    { hint: `Add ${configFileNames[0]} or a "${PACKAGE_KEY}" key in package.json.` });
}

/**
 * Read the unvalidated config value from a located source. Config modules are
 * loaded synchronously, so they must not use top-level await. Node caches
 * loaded modules for the life of the process.
 *
 * @param {{ file: string, kind: 'module' | 'package.json' }} found
 * @returns {unknown}
 */
export function loadConfig({ file, kind }) {
  if (kind === 'package.json') return readPackageJson(file)[PACKAGE_KEY];

  let exports;
  try {
    exports = loadModule(file);
  } catch (cause) {
    const hint = loadHint(cause?.code);
    throw new BuildGatesError(codes.CONFIG_LOAD_FAILED,
      `could not load the config module: ${cause?.message ?? cause}`, { file, hint, cause });
  }
  if (exports?.[Symbol.toStringTag] !== 'Module') return exports;
  if (!Object.hasOwn(exports, 'default')) {
    throw new BuildGatesError(codes.CONFIG_LOAD_FAILED,
      'an ES module config must have a default export.', { file });
  }
  return exports.default;
}

/**
 * Whether an ES module uses top-level await. The synchronous loader rejects
 * such configs, so the fresh loader must too, before evaluating them. Source
 * that does not parse as a module is left for the import to report.
 */
function usesTopLevelAwait(source) {
  let ast;
  try {
    ast = parse(source, { sourceType: 'module' });
  } catch {
    return false;
  }
  let found = false;
  traverse(ast, {
    Function(path) {
      path.skip();
    },
    'AwaitExpression|ForOfStatement'(path) {
      if (path.isAwaitExpression() || path.node.await) {
        found = true;
        path.stop();
      }
    },
  });
  return found;
}

/** A file's real path, or the path itself if it has none. */
function realPath(file) {
  try {
    return realpathSync(file);
  } catch {
    return file;
  }
}

/** A content hash of a file, or 'missing'. */
function contentHash(file) {
  try {
    return createHash('sha256').update(readFileSync(file)).digest('hex');
  } catch {
    return 'missing';
  }
}

/** The last fresh load of each config file: { hashes, value, dependencies }. */
const freshLoads = new Map();

/** Evaluate a config module in a new worker thread, which has its own module caches. */
function loadInWorker(file) {
  return new Promise((resolvePromise, reject) => {
    // Start from string input that imports the worker module. A file entry
    // point would fail under an inherited --input-type, as in
    // `node --input-type=module -e '…'` (ERR_INPUT_TYPE_NOT_ALLOWED); a
    // dynamic import is valid string input of either type.
    const entry = `import(${JSON.stringify(new URL('./config-worker.js', import.meta.url).href)});`;
    const worker = new Worker(entry, { eval: true, workerData: file });
    // `node --watch` makes the worker report each file it imports, before the result.
    worker.on('message', message => {
      if (message?.buildGatesConfig === undefined) return;
      resolvePromise(message.buildGatesConfig);
      void worker.terminate();
    });
    worker.once('error', reject);
    worker.once('exit', code => reject(new Error(`the config module exited the worker with code ${code}.`)));
  });
}

/**
 * Read the current config value, and the local files it imports, bypassing
 * Node's module caches (issue #67). Watch-mode hosts call this after the
 * config file, or a file it imports, changes. The module is evaluated in a
 * fresh worker thread, so the files it imports are read again too. The result
 * is reused while the config and every file it loaded keep their contents, as
 * the module cache did for an unchanged config before.
 *
 * `dependencies` lists the config file and every local file (outside
 * `node_modules`) that it imported or required, as absolute paths. A load that
 * fails carries the files known so far in the error's `dependencies`, so a
 * host can watch them and retry when one is fixed. `hashes` maps each file to
 * a hash of its contents as it was read for this load (`sha256` hex, or
 * 'missing'), taken before evaluation, so a host can tell whether a file
 * changed since: hashing later could miss an edit made during the load.
 *
 * @param {{ file: string, kind: 'module' | 'package.json' }} found
 * @returns {Promise<{ value: unknown, dependencies: readonly string[], hashes: Readonly<Record<string, string>> }>}
 */
export async function loadConfigGraph({ file, kind }) {
  if (kind === 'package.json') {
    // Hash before reading, so an edit during the read is seen as a change.
    const hash = contentHash(file);
    return { value: readPackageJson(file)[PACKAGE_KEY], dependencies: [file], hashes: Object.freeze({ [file]: hash }) };
  }

  const previous = freshLoads.get(file);
  // Hash before reading, so an edit during the load is seen as a change.
  const before = new Map([file, ...(previous?.dependencies ?? [])].map(path => [path, contentHash(path)]));
  if (previous && [...previous.hashes].every(([path, hash]) => before.get(path) === hash)) {
    return { value: previous.value, dependencies: previous.dependencies, hashes: previous.hashObject };
  }

  // A failed load keeps the files the last load found, so restoring a deleted
  // or broken import recovers.
  const fail = (message, { hint, cause, dependencies = [], hashes = {} } = {}) =>
    Object.assign(new BuildGatesError(codes.CONFIG_LOAD_FAILED, message, { file, hint, cause }), {
      dependencies: Object.freeze([...new Set([file, ...dependencies, ...(previous?.dependencies ?? [])])]),
      hashes: Object.freeze({ [file]: before.get(file), ...hashes }),
    });

  let source;
  try {
    source = readFileSync(file, 'utf8');
  } catch (cause) {
    throw fail(`could not load the config module: ${cause.message}`, { cause });
  }
  if (extname(file) !== '.cjs' && usesTopLevelAwait(source)) {
    throw fail('the config module uses top-level await.', { hint: asyncHint });
  }

  let result;
  try {
    result = await loadInWorker(file);
  } catch (cause) {
    throw fail(`could not load the config module: ${cause?.message ?? cause}`, { cause });
  }
  // The worker resolves real paths, so the config can appear under its own.
  const own = new Set([file, realPath(file)]);
  const loaded = result.files.filter(([path]) => !own.has(path));
  const dependencies = Object.freeze([file, ...loaded.map(([path]) => path)]);
  if (result.error) {
    const { kind: reason, message, name, code } = result.error;
    const known = { dependencies, hashes: Object.fromEntries(loaded) };
    if (reason === 'no-default') throw fail('an ES module config must have a default export.', known);
    if (reason === 'uncloneable') {
      throw fail(`the config value must be plain data: ${message}`, known);
    }
    const cause = Object.assign(new Error(message), { name, code });
    const hint = loadHint(code);
    throw fail(`could not load the config module: ${message}`, { cause, hint, ...known });
  }

  // Let the synchronous loader see the edit too: Node caches CommonJS modules
  // under their resolved real path, which differs from `file` when the file
  // or a parent directory is a symlink.
  delete loadModule.cache[file];
  try {
    delete loadModule.cache[loadModule.resolve(file)];
  } catch {
    // Not resolvable as CommonJS; nothing cached.
  }

  // Each file's hash as the worker read it before evaluating it, so an edit
  // during the load is seen as a change. The config's is the one read above.
  const hashes = new Map([[file, before.get(file)], ...loaded]);
  const hashObject = Object.freeze(Object.fromEntries(hashes));
  freshLoads.set(file, { hashes, hashObject, value: result.value, dependencies });
  return { value: result.value, dependencies, hashes: hashObject };
}

/**
 * Read the current config value, bypassing Node's module caches, including
 * for the files the config imports. See `loadConfigGraph`.
 *
 * @param {{ file: string, kind: 'module' | 'package.json' }} found
 * @returns {Promise<unknown>}
 */
export async function loadConfigFresh(found) {
  return (await loadConfigGraph(found)).value;
}

function invalid(message, file) {
  return new BuildGatesError(codes.INVALID_CONFIG, message, {
    file,
    hint: 'Expected { environments: [<one or more unique, non-empty names>], ' +
      'groups?: { <name>: [<one or more of the environments>] } }.',
  });
}

const quote = quoteName;
const isPlainObject = value => value !== null && typeof value === 'object'
  && [Object.prototype, null].includes(Object.getPrototypeOf(value));

/**
 * Check the `groups` value against the environments (ADR 0013) and return a
 * frozen copy, or undefined when there are none. Groups cannot contain groups.
 */
function validateGroups(value, environments, file) {
  if (value === undefined) return undefined;
  if (!isPlainObject(value)) {
    throw invalid('"groups" must be an object that maps each group name to a list of environments.', file);
  }
  const names = Object.keys(value);
  if (names.length === 0) return undefined;
  const entries = names.map(name => {
    const where = `"groups"[${quote(name)}]`;
    if (name === '') throw invalid('group names must be non-empty.', file);
    if (environments.includes(name)) {
      throw invalid(`group ${quote(name)} has the name of an environment; group and environment names must differ.`, file);
    }
    const members = value[name];
    if (!Array.isArray(members)) throw invalid(`${where} must be an array of environment names.`, file);
    if (members.length === 0) throw invalid(`${where} must list at least one environment.`, file);
    const list = Array.from(members);
    list.forEach((member, index) => {
      if (typeof member !== 'string' || member === '') throw invalid(`${where}[${index}] must be a non-empty string.`, file);
      if (Object.hasOwn(value, member)) {
        throw invalid(`${where} lists the group ${quote(member)}; groups cannot contain groups, so list its environments instead.`, file);
      }
      if (!environments.includes(member)) {
        throw invalid(`${where} lists ${quote(member)}, which is not a configured environment. ` +
          `Configured: ${environments.map(quote).join(', ')}.`, file);
      }
      if (list.indexOf(member) !== index) throw invalid(`${where} lists ${quote(member)} more than once.`, file);
    });
    return [name, Object.freeze(list)];
  });
  return Object.freeze(Object.fromEntries(entries));
}

/**
 * Check a config value and return a frozen, normalized copy. Names are
 * compared exactly: no trimming or case folding. `groups` is present only
 * when the config defines at least one group.
 *
 * @param {unknown} value
 * @param {string} [file] Reported in diagnostics.
 * @returns {Readonly<{ environments: readonly string[], groups?: Readonly<Record<string, readonly string[]>> }>}
 */
export function validateConfig(value, file) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw invalid('the config must be an object.', file);
  }
  const unknown = Object.keys(value).filter(key => !allowedKeys.has(key));
  if (unknown.length > 0) {
    throw invalid(`unknown config keys: ${unknown.map(key => JSON.stringify(key)).join(', ')}.`, file);
  }
  const { environments } = value;
  if (!Array.isArray(environments)) {
    throw invalid('"environments" must be an array of names.', file);
  }
  if (environments.length === 0) {
    throw invalid('"environments" must list at least one name.', file);
  }
  const names = Array.from(environments);
  const bad = names.findIndex(name => typeof name !== 'string' || name === '');
  if (bad !== -1) {
    throw invalid(`"environments"[${bad}] must be a non-empty string.`, file);
  }
  const duplicates = [...new Set(names.filter((name, index) => names.indexOf(name) !== index))];
  if (duplicates.length > 0) {
    throw invalid(`duplicate environment names: ${duplicates.map(name => JSON.stringify(name)).join(', ')}.`, file);
  }
  const groups = validateGroups(value.groups, names, file);
  return Object.freeze({ environments: Object.freeze(names), ...(groups && { groups }) });
}

/**
 * The environments a name in an `env()` call stands for: itself if it is an
 * environment, its members if it is a group, or undefined if it is neither.
 *
 * @param {{ environments: readonly string[], groups?: Readonly<Record<string, readonly string[]>> }} config
 * @param {string} name
 * @returns {readonly string[] | undefined}
 */
export function environmentsOf(config, name) {
  if (config.environments.includes(name)) return [name];
  if (config.groups && Object.hasOwn(config.groups, name)) return config.groups[name];
  return undefined;
}

/**
 * A stable digest of a normalized config for cache keys and build reports.
 * Groups are included, sorted, only when there are any, so a config without
 * groups keeps the digest it had before groups existed (ADR 0013).
 *
 * @param {{ environments: readonly string[], groups?: Readonly<Record<string, readonly string[]>> }} config
 */
export function configDigest(config) {
  const groups = config.groups && Object.keys(config.groups).sort()
    .map(name => [name, [...config.groups[name]].sort()]);
  const canonical = JSON.stringify({ schema: 1, environments: config.environments, ...(groups && { groups }) });
  return `sha256:${createHash('sha256').update(canonical).digest('hex')}`;
}
