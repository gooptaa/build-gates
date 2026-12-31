import { createHash } from 'node:crypto';
import { isAbsolute, posix, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  BuildGatesError, beginOutputs, codes, combineOutputs, configDigest, coreVersion, createManifest, createProvenanceCheck, loadConfig,
  locateConfig, parseManifestOption, resolveBuildGatesFresh, selectTarget, serializeManifest, settleOutputs, targetStamp,
  validateConfig,
} from '#core';

import { excludePackages } from './plugin-core.js';

/** Shared with the loader, which reads the plugin's state from its context. */
export const STATE = Symbol.for('build-gates.webpack.state');
/** The stamp the loader appends to each compiled module, when the build writes a manifest (ADR 0016). */
export const STAMP = Symbol.for('build-gates.webpack.stamp');
/** The provenance check for the current compilation, for the library loader. */
const LIBRARIES = Symbol.for('build-gates.webpack.libraries');
const APPLIED = Symbol.for('build-gates.webpack.applied');
const NAME = 'BuildGatesPlugin';
const loader = fileURLToPath(new URL('./webpack-loader.js', import.meta.url));
const libraryLoader = fileURLToPath(new URL('./webpack-library-loader.js', import.meta.url));
const optionKeys = new Set(['target', 'config', 'test', 'include', 'exclude', 'packages', 'manifest']);

// Rspack wraps a loader's error in a ModuleBuildError that keeps only its
// message, so recognize a Build Gates error by that message too. Match the
// text Build Gates writes ("[BG102] Build Gates: ..."), not how the host
// prefixes it, which neither host documents (ADR 0015).
const isBuildGatesError = error => /^BG\d{3}$/.test(String(error?.error?.code ?? error?.code ?? ''))
  || /\[BG\d{3}\] Build Gates: /.test(String(error?.message ?? ''));

/** Whether this Webpack version normalizes build dependencies to { dependency, optional } (5.111 and later). */
function normalizesToObjects(version) {
  const [major, minor] = String(version ?? '').split('.').map(Number);
  return major > 5 || (major === 5 && minor >= 111);
}

/** A cache name segment for a target: the name itself when it is safe in a path, otherwise a digest. */
function cacheSegment(target) {
  return /^[A-Za-z0-9_-][A-Za-z0-9_.-]{0,63}$/.test(target) ? target
    : `x${createHash('sha256').update(target).digest('hex').slice(0, 16)}`;
}

/**
 * Webpack integration for Build Gates. The plugin resolves the config and the
 * target at the start of every run, adds a pre-loader that compiles predicates
 * in matching modules, and keys the persistent cache by target and config.
 */
export class BuildGatesPlugin {
  /**
   * @param {{ target?: string, config?: string, test?: unknown, include?: unknown,
   *   exclude?: unknown, packages?: string[] }} [options] `target` and `config` follow ADR 0002. `test`,
   *   `include`, and `exclude` are Webpack rule conditions for the modules to compile;
   *   by default every JS and TS module outside node_modules. `packages` names
   *   the installed packages to compile too.
   */
  constructor(options = {}) {
    if (options === null || typeof options !== 'object' || Array.isArray(options)) {
      throw new TypeError('BuildGatesPlugin options must be an object.');
    }
    const unknown = Object.keys(options).filter(key => !optionKeys.has(key));
    if (unknown.length > 0) {
      throw new TypeError(`Unknown BuildGatesPlugin options: ${unknown.join(', ')}.`);
    }
    this.options = { test: /\.[cm]?[jt]sx?$/, ...options };
    // An explicit exclude: undefined skips nothing, as before.
    if (options.packages !== undefined || !Object.hasOwn(options, 'exclude')) this.options.exclude = excludePackages(options);
    this.manifest = parseManifestOption(options.manifest);
  }

  apply(compiler) {
    if (compiler[APPLIED]) {
      throw new BuildGatesError(codes.CONFLICTING_INTEGRATION,
        'BuildGatesPlugin is applied more than once to the same compiler.');
    }
    compiler[APPLIED] = true;

    const { target, config, test, include, exclude } = this.options;
    const { manifest } = this;
    /** Each compilation's manifest, since the hosts drop an asset's source once it is written. */
    const emitted = new WeakMap();
    const manifestFile = compilation => resolve(compilation.getPath(compiler.outputPath, {}), manifest.fileName);
    const inputs = { cwd: compiler.context, options: { target, config } };

    // Locating the config does not load it, so it cannot see a stale module.
    let found;
    try {
      found = locateConfig(inputs);
    } catch {
      // Reported when the run resolves.
    }
    const configFile = found?.file;
    // The digest of the config's value, which can depend on environment
    // variables or files the config reads, not only on its source. The cache
    // options are read before the run, so the config is loaded here, from
    // Node's module cache if this process loaded it before. An error is
    // reported when the run resolves.
    let digest = null;
    try {
      if (found) digest = configDigest(validateConfig(loadConfig(found), found.file));
    } catch {
      // Reported when the run resolves.
    }

    // The persistent cache must never return a module compiled for another
    // target, config, or Build Gates version. Webpack's filesystem cache and
    // Rspack's persistent cache track the config file and its imports as build
    // dependencies; the target and the config's digest are part of the
    // version, so a config whose value changes without an edit, such as one
    // that reads an environment variable, does not restore old modules.
    //
    // The plugin sets these options in apply(), after the host normalized them
    // and before its cache plugins read them. Neither host documents that
    // timing or the normalized shape (ADR 0015), so fail on a cache this code
    // does not recognize rather than leave it unkeyed.
    const { cache } = compiler.options;
    const selected = () => selectTarget({ option: target })?.value ?? null;
    const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);
    const unkeyable = detail => new BuildGatesError(codes.CONFLICTING_INTEGRATION,
      `BuildGatesPlugin cannot key this cache by target: ${detail}, so it could restore modules ` +
      'compiled for another target. Disable the cache, or report this with the host version.');
    if (isObject(cache)) {
      if (!['memory', 'filesystem', 'persistent'].includes(cache.type)) {
        throw unkeyable(`the cache type ${JSON.stringify(cache.type)} is not one it supports`);
      }
      if (cache.type === 'filesystem' && cache.buildDependencies !== undefined && !isObject(cache.buildDependencies)) {
        throw unkeyable('the filesystem cache\'s buildDependencies is not an object');
      }
      if (cache.type === 'persistent' && ((cache.buildDependencies !== undefined && !Array.isArray(cache.buildDependencies))
        || (cache.version !== undefined && typeof cache.version !== 'string'))) {
        throw unkeyable('the persistent cache\'s buildDependencies is not an array, or its version is not a string');
      }
    }
    if (cache && cache.type === 'filesystem') {
      cache.version = JSON.stringify([cache.version ?? null, 'build-gates', coreVersion, selected(), digest, Boolean(manifest)]);
      if (configFile) {
        // Webpack has normalized the options by now. From Webpack 5.111 each
        // entry is { dependency, optional }, and a bare path makes storing
        // the cache fail. Match the form of the entries already there; with
        // none, as through the Node API, go by the version.
        const sample = Object.values(cache.buildDependencies ?? {}).flat()[0];
        const objects = sample === undefined ? normalizesToObjects(compiler.webpack?.version)
          : typeof sample === 'object' && sample !== null;
        const entry = objects ? { dependency: configFile, optional: false } : configFile;
        cache.buildDependencies = { ...cache.buildDependencies, buildGates: [entry] };
      }
    }
    // Rspack 2 normalizes its persistent cache with a string version and an
    // array of build dependencies. Without this it restores a module compiled
    // for another target.
    if (cache && cache.type === 'persistent') {
      cache.version = JSON.stringify([cache.version || null, 'build-gates', coreVersion, selected(), digest, Boolean(manifest)]);
      if (configFile) cache.buildDependencies = [...(cache.buildDependencies ?? []), configFile];
    }

    // One cache per target (issue #69). Both hosts keep one version in each
    // cache location and discard the whole cache when the version changes, so
    // alternating targets in one location rebuilt every module. Both fill in
    // the cache's name, and its location as the cache directory joined with
    // that name, after plugins are applied and before afterEnvironment, which
    // neither documents (ADR 0015); so the plugin renames the cache there. A
    // location the project sets is its own: the cache stays correct there,
    // and rebuilds when the target changes.
    if (cache?.type === 'filesystem' || cache?.type === 'persistent') {
      const filesystem = cache.type === 'filesystem';
      const ownLocation = (filesystem ? cache.cacheLocation : cache.storage?.location) !== undefined;
      compiler.hooks.afterEnvironment.tap(NAME, () => {
        const value = selected();
        const directory = filesystem ? cache.cacheDirectory : cache.storage?.directory;
        if (ownLocation || value === null || typeof cache.name !== 'string' || typeof directory !== 'string') return;
        cache.name = `${cache.name}-build-gates-${cacheSegment(value)}`;
        if (filesystem) cache.cacheLocation = resolve(directory, cache.name);
        else cache.storage.location = resolve(directory, cache.name);
      });
    }

    const rule = { enforce: 'pre', test, include, exclude, loader };
    for (const key of Object.keys(rule)) if (rule[key] === undefined) delete rule[key];
    compiler.options.module.rules.push(rule);
    // A library's manifest can change between builds, so read them once per
    // compilation, before its modules are built.
    let libraries;
    compiler.options.module.rules.push({
      enforce: 'pre', test: file => libraries?.recordedStamp(file) !== undefined, loader: libraryLoader,
    });

    // { resolution, configFile, files } after a successful resolution,
    // otherwise { error, configFile, files } with the last known config file.
    // `files` are the config and the local files it imports (issue #67).
    let state = { configFile, files: configFile ? [configFile] : [] };
    const refresh = async () => {
      try {
        const resolution = await resolveBuildGatesFresh(inputs);
        if (state.resolution && resolution.target !== state.resolution.target) {
          const error = new BuildGatesError(codes.CONFLICTING_INTEGRATION,
            'the target changed during a watch session; restart the build.',
            { file: resolution.configFile });
          error.dependencies = resolution.dependencies;
          throw error;
        }
        state = { resolution, configFile: resolution.configFile, files: [...resolution.dependencies] };
      } catch (error) {
        const failed = error.configFile ?? error.file ?? state.configFile;
        state = {
          error, configFile: failed,
          files: error.dependencies ? [...error.dependencies] : failed ? [failed] : state.files,
        };
      }
    };

    // A single build reads the current config and fails before compiling.
    compiler.hooks.beforeRun.tapPromise(NAME, async () => {
      await refresh();
      if (state.error) throw state.error;
    });

    // A watch build reads the config on the first run, after it changes or is
    // removed, and after a failure. Failures become compilation errors so the
    // watcher keeps running.
    // modifiedFiles and removedFiles are documented by both hosts.
    compiler.hooks.watchRun.tapPromise(NAME, async () => {
      const touched = [compiler.modifiedFiles, compiler.removedFiles]
        .some(changed => state.files.some(file => changed?.has(file)));
      if (!state.resolution || state.error || touched) await refresh();
    });

    compiler.hooks.compilation.tap(NAME, compilation => {
      compiler.webpack.NormalModule.getCompilationHooks(compilation).loader
        .tap(NAME, context => {
          context[STATE] = state;
          context[LIBRARIES] = libraries;
          context[STAMP] = manifest && state.resolution ? targetStamp(state.resolution) : undefined;
        });
    });

    // Fail the compilation itself on a resolution error, even when no module
    // uses Build Gates, and watch the config so fixing it rebuilds.
    compiler.hooks.thisCompilation.tap(NAME, compilation => {
      libraries = state.resolution ? createProvenanceCheck(state.resolution) : undefined;
      for (const file of state.files) compilation.fileDependencies.add(file);
      if (state.error) compilation.errors.push(state.error);
      // A target source that named another target (BG007) is a warning.
      for (const message of state.resolution?.warnings ?? []) {
        compilation.warnings.push(Object.assign(new Error(message), { name: 'BuildGatesWarning' }));
      }
      // Every module the build bundles, its own and node_modules alike: fail
      // on one compiled ahead of time for another target or config, and note
      // whether the build compiled any itself (ADR 0016).
      let compiledAny = false;
      compilation.hooks.finishModules.tap(NAME, modules => {
        if (!state.resolution) return;
        const check = libraries;
        const own = targetStamp(state.resolution);
        for (const module of modules) {
          // Compiled by this build, whatever later loaders did to the comment.
          const compiled = module.buildInfo?.buildGatesStamp === own;
          if (compiled) compiledAny = true;
          const file = typeof module.resource === 'string' ? module.resource.split('?', 1)[0] : undefined;
          if (!file || !isAbsolute(file)) continue;
          const code = module.originalSource?.()?.source?.();
          if (typeof code !== 'string') continue;
          const result = check.outdated(file, code, {
            readStamp: module.buildInfo?.buildGatesLibraryStamp, unchanged: module.loaders?.length === 0,
          }) ?? check(file, code, { compiled });
          if (result === 'own') compiledAny = true;
          else if (result) compilation.errors.push(result);
        }
      });

      // Name the target in the output: a manifest, on unless the option is
      // false. At the report stage, after the hosts settle the outputs' names,
      // so the manifest can list them.
      if (!manifest) return;
      compilation.hooks.processAssets.tap({
        name: NAME, stage: compiler.webpack.Compilation.PROCESS_ASSETS_STAGE_REPORT,
      }, () => {
        if (!state.resolution) return;
        if (compilation.getAsset(manifest.fileName)) {
          compilation.errors.push(new BuildGatesError(codes.CONFLICTING_INTEGRATION,
            `the manifest file name ${JSON.stringify(manifest.fileName)} is already an output of this build; choose another fileName.`));
          return;
        }
        const base = posix.dirname(manifest.fileName);
        // Each chunk's files, whatever their names: its code, not the source
        // maps and other auxiliary files.
        const outputs = [...compilation.chunks].flatMap(chunk => [...chunk.files])
          .map(name => posix.relative(base, name));
        // Another build that writes to this directory, such as another
        // config of a multi-compiler, may have recorded its outputs in the
        // same manifest: keep them (issue #129).
        const compiled = compiledAny ? outputs : [];
        // Every other file, assets included, replaces an earlier output of its name.
        const other = compilation.getAssets().map(({ name }) => posix.relative(base, name)).filter(name => !compiled.includes(name));
        const own = { compiled, other, began: beginOutputs(manifestFile(compilation), compiler.outputFileSystem) };
        const stamped = combineOutputs(manifestFile(compilation), state.resolution, {
          ...own, fs: compiler.outputFileSystem,
        });
        const source = serializeManifest(createManifest(state.resolution, { ...manifest, ...stamped, cwd: compiler.context }));
        emitted.set(compilation, { source, own });
        compilation.emitAsset(manifest.fileName, new compiler.webpack.sources.RawSource(source));
      });
    });

    // Once the files are written, account for a build that wrote the same
    // manifest meanwhile, and for outputs that output.clean removed.
    if (manifest) {
      compiler.hooks.afterEmit.tap(NAME, compilation => {
        const written = emitted.get(compilation);
        if (written) settleOutputs(manifestFile(compilation), written.source, { ...written.own, fs: compiler.outputFileSystem });
      });
    }

    // Webpack emits despite module errors outside production mode. Never emit
    // a build that Build Gates rejected.
    compiler.hooks.shouldEmit.tap(NAME, compilation => {
      // Copy first: in Rspack 2.0.0, compilation.errors.some() misses errors
      // the array holds.
      if ([...compilation.errors].some(isBuildGatesError)) return false;
    });
  }
}
