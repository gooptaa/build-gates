// The Rollup-compatible plugin shared by build-gates/rollup and build-gates/vite.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, isAbsolute, posix, resolve } from 'node:path';

import {
  BuildGatesError, COMPILE_TIME_SPECIFIER, codes, combineOutputs, createManifest, createProvenanceCheck,
  mentionsSpecifier, parseManifestOption, resolveBuildGatesFresh, serializeManifest, settleOutputs, targetStamp, transform,
} from '#core';

const optionKeys = new Set(['target', 'config', 'include', 'exclude', 'manifest']);
const defaults = { include: /\.[cm]?[jt]sx?$/, exclude: /[\\/]node_modules[\\/]/ };

/** A content hash of one file, or 'missing'. */
function hashFile(file) {
  try {
    return createHash('sha256').update(readFileSync(file)).digest('hex');
  } catch {
    return 'missing';
  }
}

/**
 * A content hash of the config and the files it imports. `known` gives the
 * hash of a file as it was read, where one was taken; other files are hashed
 * now.
 */
function fingerprint(files, known = {}) {
  if (!files?.length) return undefined;
  return files.map(file => `${file}\0${known[file] ?? hashFile(file)}`).join('\n');
}

function toMatcher(condition, name) {
  const list = condition === undefined ? [] : [condition].flat();
  for (const item of list) {
    if (!(item instanceof RegExp) && typeof item !== 'function') {
      throw new TypeError(`Build Gates option ${name} must be a RegExp, a function, or an array of them.`);
    }
  }
  return file => list.some(item => (item instanceof RegExp ? item.test(file) : item(file)));
}

/**
 * When an earlier hook changed the module, as @rollup/plugin-typescript's load
 * hook does, a diagnostic's position refers to the changed code. Compile the
 * file on disk instead and report its diagnostic, which has the original
 * position. If the file cannot be compiled the same way, keep the error.
 */
function originalDiagnostic(error, file, code, resolution) {
  if (!(error instanceof BuildGatesError)) return error;
  let original;
  try {
    original = readFileSync(file, 'utf8');
  } catch {
    return error;
  }
  if (original === code) return error;
  try {
    transform(original, { filename: file, resolution });
  } catch (originalError) {
    if (originalError instanceof BuildGatesError && originalError.code === error.code) return originalError;
  }
  return error;
}

/**
 * The resolution state one plugin instance shares across builds: a fresh
 * resolve per build, a content-hash check before compiling, and an error when
 * the target changes mid-session.
 *
 * @param {{ target?: string, config?: string }} options
 */
export function createSession({ target, config }) {
  // { resolution, configFile, files, fingerprint } after a successful
  // resolution, otherwise { error, configFile, files, fingerprint } with the
  // last known config file. `files` are the config and the local files it
  // imports (issue #67); the fingerprint is their contents when they were read.
  let state = {};
  const context = { cwd: process.cwd() };
  let inflight;

  async function resolveNow() {
    // Hash the known files before reading, so an edit during the read is seen
    // as a change. The core reports the hash of each file as it was read
    // (issue #67), which covers files found by this read; those take
    // precedence. Only a file neither covers is hashed afterwards.
    const before = Object.fromEntries((state.files ?? []).map(file => [file, hashFile(file)]));
    const hashOf = (files, read) => fingerprint(files, { ...before, ...read });
    try {
      const resolution = await resolveBuildGatesFresh({ cwd: context.cwd, options: { target, config } });
      if (state.resolution && resolution.target !== state.resolution.target) {
        throw Object.assign(new BuildGatesError(codes.CONFLICTING_INTEGRATION,
          'the target changed during a watch session; restart the build.',
          { file: resolution.configFile }), { dependencies: resolution.dependencies, hashes: resolution.dependencyHashes });
      }
      const files = [...resolution.dependencies];
      state = { resolution, configFile: resolution.configFile, files, fingerprint: hashOf(files, resolution.dependencyHashes) };
    } catch (error) {
      const configFile = error.configFile ?? error.file ?? state.configFile;
      const files = error.dependencies ? [...error.dependencies] : configFile ? [configFile] : (state.files ?? []);
      state = { error, configFile, files, fingerprint: hashOf(files, error.hashes) };
    }
  }

  /** Re-resolve; concurrent callers share one resolution. */
  function refresh() {
    inflight ??= resolveNow().finally(() => { inflight = undefined; });
    return inflight;
  }

  /**
   * Re-resolve if the contents of the config or a file it imports changed
   * since they were read. This
   * keeps long-lived dev servers correct without relying on watcher events.
   */
  async function ensureCurrent() {
    if (inflight) await inflight;
    if (!isCurrent()) await refresh();
  }

  /** Whether the config and the files it imports still have the contents that were read. */
  function isCurrent() {
    return !state.files?.length || fingerprint(state.files) === state.fingerprint;
  }

  return { context, refresh, ensureCurrent, isCurrent, getState: () => state };
}

/** The error for a manifest file name that an output already uses. */
/**
 * Marks each plugin object the adapters return, so that a build can count
 * its Build Gates plugins, whichever copy of the package made them.
 */
export const PLUGIN = Symbol.for('build-gates.plugin');

/**
 * BG301 for a build with more than one Build Gates plugin (issue #77). Each
 * resolves its own target, and the first one to transform a module wins, so
 * the others' targets would be ignored, and their manifests would name them.
 */
export function duplicatePlugins(host, plugins) {
  const count = (plugins ?? []).filter(plugin => plugin?.[PLUGIN]).length;
  if (count < 2) return undefined;
  return new BuildGatesError(codes.CONFLICTING_INTEGRATION,
    `the Build Gates plugin is added ${count} times to the same ${host} build, so only the first one's ` +
    'target would be used. Keep one, and set the target there, such as in the app config rather than a ' +
    'shared preset.');
}

export function manifestCollision(fileName) {
  return new BuildGatesError(codes.CONFLICTING_INTEGRATION,
    `the manifest file name ${JSON.stringify(fileName)} is already an output of this build; choose another fileName.`);
}

/**
 * Validate plugin options and build the include and exclude matchers, which
 * test a module path without its query.
 *
 * @param {unknown} options
 */
export function parseOptions(options) {
  if (options === null || typeof options !== 'object' || Array.isArray(options)) {
    throw new TypeError('Build Gates plugin options must be an object.');
  }
  const unknown = Object.keys(options).filter(key => !optionKeys.has(key));
  if (unknown.length > 0) {
    throw new TypeError(`Unknown Build Gates plugin options: ${unknown.join(', ')}.`);
  }
  return {
    target: options.target,
    config: options.config,
    include: toMatcher(options.include ?? defaults.include, 'include'),
    exclude: toMatcher(options.exclude ?? defaults.exclude, 'exclude'),
    manifest: parseManifestOption(options.manifest),
  };
}

/**
 * @param {{ target?: string, config?: string, include?: unknown, exclude?: unknown }} options
 * @param {{ name: string, host: string, nested?: {
 *   deliver(context: object, bundle: object, record: object | undefined, fileName: string | undefined): boolean,
 *   collect(context: object, bundle: object): object[],
 * } }} host `nested`: how Vite's worker builds hand their record to the app
 *   build that writes their files (issue #127). `deliver` returns whether the
 *   app's manifest covers this build; `collect` returns the workers' records.
 */
export function createPlugin(options, { name, host, nested }) {
  const { target, config, include, exclude, manifest } = parseOptions(options);
  const { context, refresh, ensureCurrent, isCurrent, getState } = createSession({ target, config });
  const compiled = new Set();
  // The stamp compiled modules carry while the build writes a manifest, and
  // is part of the cache key, so toggling the manifest recompiles (ADR 0016).
  const stampOf = resolution => (manifest ? targetStamp(resolution) : undefined);
  const cacheKeyOf = resolution => `${resolution.cacheKey}${manifest ? ':stamped' : ''}`;
  /** The manifest's path for one output of a build that writes to disk. */
  function manifestFile({ dir, file }) {
    const directory = dir ?? (file && dirname(file));
    return directory === undefined ? undefined : resolve(directory, manifest.fileName);
  }
  /**
   * Per build: the provenance check, and whether this build compiled a
   * module. By Vite environment where there is one, because a plugin object
   * in both plugins and worker.plugins takes part in both builds at once.
   */
  const provenances = new WeakMap();
  const scopeOf = hookContext => hookContext.environment ?? plugin;

  /**
   * A cache key for a module's transformed code, for hosts that cache it
   * outside the plugin: undefined if Build Gates does not compile the module,
   * false if the resolution failed or the config changed since it was read.
   */
  function cacheKeyFor(id, code) {
    const file = id.split('?', 1)[0];
    if (id.startsWith('\0') || !include(file) || exclude(file) || !mentionsSpecifier(code)) {
      return undefined;
    }
    const { resolution } = getState();
    return resolution && isCurrent() ? `build-gates:${cacheKeyOf(resolution)}` : false;
  }

  const plugin = {
    name,
    [PLUGIN]: true,

    // Every build, and every watch rebuild, reads the current config and fails
    // before transforming anything if the config or target is invalid.
    async buildStart(inputOptions) {
      const duplicate = duplicatePlugins(host, inputOptions?.plugins);
      if (duplicate) this.error(duplicate);
      await refresh();
      const state = getState();
      for (const file of state.files ?? []) this.addWatchFile(file);
      if (state.error) this.error(state.error);
      // A target source that named another target (BG007).
      for (const message of state.resolution.warnings) this.warn(message);
      provenances.set(scopeOf(this), {
        check: createProvenanceCheck(state.resolution), cacheKey: cacheKeyOf(state.resolution), compiledAny: false,
      });
    },

    // Every module the build bundles, its own and node_modules alike: fail
    // on one compiled ahead of time for another target or config, and note
    // whether the build compiled any itself (ADR 0016). Rollup calls this for
    // cached modules too; Vite's dev server does not call it.
    moduleParsed(info) {
      const provenance = provenances.get(scopeOf(this));
      if (!provenance || info.id.startsWith('\0') || typeof info.code !== 'string') return;
      // Compiled by this build, whatever later plugins did to the comment.
      if (info.meta?.buildGates?.cacheKey === provenance.cacheKey) provenance.compiledAny = true;
      const file = info.id.split('?', 1)[0];
      if (!isAbsolute(file)) return;
      const result = provenance.check(file, info.code);
      if (result === 'own') provenance.compiledAny = true;
      else if (result) this.error(result);
    },

    // A compile-time import that reaches resolution came from a module the
    // plugin did not compile, for example one excluded by include/exclude.
    resolveId(source, importer, resolveOptions) {
      if (source !== COMPILE_TIME_SPECIFIER) return null;
      // Vite's dependency scanner reads raw sources; leave the import to the
      // transform that runs before the module is served or bundled.
      if (resolveOptions?.scan) return { id: source, external: true };
      this.error(new BuildGatesError(codes.CONFLICTING_INTEGRATION,
        `${COMPILE_TIME_SPECIFIER} reached module resolution, so the importing module was not ` +
        'compiled by Build Gates. Check the include and exclude options and plugin order.',
        { file: importer }));
    },

    async transform(code, id) {
      const file = id.split('?', 1)[0];
      if (id.startsWith('\0') || !include(file) || exclude(file)) return null;
      if (!mentionsSpecifier(code)) return null;

      compiled.add(id);
      await ensureCurrent();
      const state = getState();
      // Modules that use Build Gates depend on the config and its imports:
      // editing one rebuilds them.
      for (const file of state.files ?? []) this.addWatchFile(file);
      if (state.error) this.error(state.error);
      if (!state.resolution) {
        this.error(new BuildGatesError(codes.CONFLICTING_INTEGRATION,
          'the Build Gates plugin transformed a module before buildStart resolved a target.', { file }));
      }
      let result;
      try {
        result = transform(code, { filename: file, resolution: state.resolution, stamp: stampOf(state.resolution) });
      } catch (error) {
        this.error(originalDiagnostic(error, file, code, state.resolution));
      }
      // null: a module that only mentions the specifier and that Build Gates
      // cannot parse is left to the host and later plugins (#70).
      if (!result) return null;
      // The stamp in meta records that this build compiled the module, for
      // the manifest (ADR 0016): a later plugin may remove the comment.
      return {
        code: result.code, map: result.map,
        meta: { buildGates: { cacheKey: cacheKeyOf(state.resolution), stamp: stampOf(state.resolution) } },
      };
    },

    // Rollup's cache option reuses transformed modules across builds. Never
    // reuse one compiled for another target, config, or Build Gates version.
    // Rollup passes the transformed code here, so the module's meta records
    // whether Build Gates compiled it. This is a first-result hook: return
    // null otherwise, so later plugins can still request recompilation.
    shouldTransformCachedModule({ meta }) {
      const cacheKey = meta?.buildGates?.cacheKey;
      const { resolution } = getState();
      return cacheKey !== undefined && (!resolution || cacheKey !== cacheKeyOf(resolution)) ? true : null;
    },

    // Name the target in each output: a manifest, on unless the option is
    // false, with the stamp and outputs when the build compiled a module. buildStart
    // failed the build if the resolution did. Run last: Vite's own
    // generateBundle drops assets from builds that do not emit them, such as
    // SSR builds, and the manifest describes the code, not an asset.
    generateBundle: {
      order: 'post',
      handler(outputOptions, bundle, isWrite) {
        const { resolution } = getState();
        if (!resolution) return;
        const stamp = targetStamp(resolution);
        const compiledAny = Boolean(provenances.get(scopeOf(this))?.compiledAny);
        // A worker for another target would ship in this build's output, so
        // check that with or without a manifest.
        const workers = nested?.collect(this, bundle) ?? [];
        const other = workers.find(worker => worker.stamp !== stamp);
        if (other) {
          this.error(new BuildGatesError(codes.CONFLICTING_INTEGRATION,
            `the worker was compiled for ${JSON.stringify(other.target)}` +
            `${other.target === resolution.target ? ' under another config' : ''}, but this build is for ` +
            `${JSON.stringify(resolution.target)}. Give the plugins in plugins and worker.plugins the same target and config.`,
            { file: other.entry }));
        }
        const outputs = Object.values(bundle).filter(file => file.type === 'chunk').map(file => file.fileName);
        const unique = (own, key) => [...new Set([...(own ? outputs : []), ...workers.flatMap(worker => worker[key])])];
        // The outputs that hold compiled code, a worker's included, and those
        // of them that a manifest lists: not a plugin's with manifest: false.
        const holding = unique(compiledAny, 'outputs');
        const recorded = unique(compiledAny && manifest, 'recorded');
        const record = holding.length > 0 ? { stamp, target: resolution.target, outputs: holding, recorded } : undefined;
        if (nested?.deliver(this, bundle, record, manifest?.fileName) || !manifest) return;
        // Rollup only warns when an emitted file replaces another.
        if (Object.hasOwn(bundle, manifest.fileName)) this.error(manifestCollision(manifest.fileName));
        const base = posix.dirname(manifest.fileName);
        const relativeName = name => posix.relative(base, name);
        const compiled = recorded.map(relativeName);
        // Another output or build that writes to this directory may have
        // recorded its outputs in the same manifest: keep them (issue #129).
        const file = isWrite ? manifestFile(outputOptions) : undefined;
        const stamped = file
          ? combineOutputs(file, resolution, { compiled, other: outputs.filter(name => !recorded.includes(name)).map(relativeName) })
          : compiled.length > 0 ? { stamp, outputs: compiled } : {};
        this.emitFile({
          type: 'asset', fileName: manifest.fileName,
          source: serializeManifest(createManifest(resolution, { ...manifest, ...stamped, cwd: context.cwd })),
        });
      },
    },

    // Once an output's files are written, account for another output or build
    // that wrote the same manifest meanwhile.
    writeBundle(outputOptions, bundle) {
      const file = manifest && manifestFile(outputOptions);
      const source = manifest && bundle[manifest.fileName]?.source;
      if (!file || source === undefined) return;
      const text = typeof source === 'string' ? source : Buffer.from(source).toString('utf8');
      const listed = JSON.parse(text).outputs ?? [];
      const base = posix.dirname(manifest.fileName);
      const nameOf = output => posix.relative(base, output.fileName);
      settleOutputs(file, text, {
        // A worker's outputs are assets of the app's bundle.
        compiled: Object.values(bundle).map(nameOf).filter(name => listed.includes(name)),
        other: Object.values(bundle).filter(output => output.type === 'chunk').map(nameOf)
          .filter(name => !listed.includes(name)),
      });
    },
  };

  return { plugin, context, refresh, isCurrent, compiled, getState, cacheKeyFor, manifest };
}
