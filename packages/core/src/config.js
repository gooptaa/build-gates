import { createHash } from 'node:crypto';
import { readFileSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { basename, dirname, extname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

import { parse } from '@babel/parser';
import traverseModule from '@babel/traverse';

import { BuildGatesError, codes } from './diagnostics.js';

const traverse = traverseModule.default ?? traverseModule;
const asyncHint = 'Config modules are loaded synchronously and cannot use top-level await.';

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
    const hint = cause?.code === 'ERR_REQUIRE_ASYNC_MODULE' ? asyncHint : undefined;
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

/**
 * Read the current config value, bypassing Node's module caches. Watch-mode
 * hosts call this after the config file changes. Modules are keyed by a
 * content hash, so an unchanged config reuses the loaded module. Modules the
 * config imports are not reloaded.
 *
 * @param {{ file: string, kind: 'module' | 'package.json' }} found
 * @returns {Promise<unknown>}
 */
export async function loadConfigFresh({ file, kind }) {
  if (kind === 'package.json') return readPackageJson(file)[PACKAGE_KEY];

  let namespace;
  try {
    const source = readFileSync(file);
    if (extname(file) !== '.cjs' && usesTopLevelAwait(source.toString('utf8'))) {
      throw new BuildGatesError(codes.CONFIG_LOAD_FAILED,
        'the config module uses top-level await.', { file, hint: asyncHint });
    }
    const hash = createHash('sha256').update(source).digest('hex').slice(0, 16);
    // Node caches CommonJS modules under their resolved real path, which
    // differs from `file` when the file or a parent directory is a symlink.
    delete loadModule.cache[file];
    delete loadModule.cache[loadModule.resolve(file)];
    namespace = await import(`${pathToFileURL(file).href}?build-gates=${hash}`);
  } catch (cause) {
    if (cause instanceof BuildGatesError) throw cause;
    throw new BuildGatesError(codes.CONFIG_LOAD_FAILED,
      `could not load the config module: ${cause?.message ?? cause}`, { file, cause });
  }
  if (!Object.hasOwn(namespace, 'default')) {
    throw new BuildGatesError(codes.CONFIG_LOAD_FAILED,
      'an ES module config must have a default export.', { file });
  }
  return namespace.default;
}

function invalid(message, file) {
  return new BuildGatesError(codes.INVALID_CONFIG, message, {
    file,
    hint: 'Expected { environments: [<one or more unique, non-empty names>], ' +
      'groups?: { <name>: [<one or more of the environments>] } }.',
  });
}

const quote = name => JSON.stringify(name);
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
