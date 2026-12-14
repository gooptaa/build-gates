import { fileURLToPath } from 'node:url';

import {
  BuildGatesError, codes, coreVersion, createManifest, locateConfig, parseManifestOption,
  resolveBuildGatesFresh, selectTarget, serializeManifest,
} from '#core';

/** Shared with the loader, which reads the plugin's state from its context. */
export const STATE = Symbol.for('build-gates.webpack.state');
const APPLIED = Symbol.for('build-gates.webpack.applied');
const NAME = 'BuildGatesPlugin';
const loader = fileURLToPath(new URL('./webpack-loader.js', import.meta.url));
const optionKeys = new Set(['target', 'config', 'test', 'include', 'exclude', 'manifest']);

// Rspack wraps a loader's error in a ModuleBuildError that keeps only its
// message, so recognize a Build Gates error by that message too.
const isBuildGatesError = error => /^BG\d{3}$/.test(String(error?.error?.code ?? error?.code ?? ''))
  || /\bBuildGatesError: \[BG\d{3}\]/.test(String(error?.message ?? ''));

/**
 * Webpack integration for Build Gates. The plugin resolves the config and the
 * target at the start of every run, adds a pre-loader that compiles predicates
 * in matching modules, and keys the persistent cache by target and config.
 */
export class BuildGatesPlugin {
  /**
   * @param {{ target?: string, config?: string, test?: unknown, include?: unknown,
   *   exclude?: unknown }} [options] `target` and `config` follow ADR 0002. `test`,
   *   `include`, and `exclude` are Webpack rule conditions for the modules to compile;
   *   by default every JS and TS module outside node_modules.
   */
  constructor(options = {}) {
    if (options === null || typeof options !== 'object' || Array.isArray(options)) {
      throw new TypeError('BuildGatesPlugin options must be an object.');
    }
    const unknown = Object.keys(options).filter(key => !optionKeys.has(key));
    if (unknown.length > 0) {
      throw new TypeError(`Unknown BuildGatesPlugin options: ${unknown.join(', ')}.`);
    }
    this.options = { test: /\.[cm]?[jt]sx?$/, exclude: /[\\/]node_modules[\\/]/, ...options };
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
    const inputs = { cwd: compiler.context, options: { target, config } };

    // Locating the config does not load it, so it cannot see a stale module.
    let configFile;
    try {
      configFile = locateConfig(inputs).file;
    } catch {
      // Reported when the run resolves.
    }

    // The persistent cache must never return a module compiled for another
    // target, config, or Build Gates version. Webpack's filesystem cache and
    // Rspack's persistent cache track the config file and its imports as build
    // dependencies; the target is part of the version.
    const { cache } = compiler.options;
    const selected = () => selectTarget({ option: target })?.value ?? null;
    if (cache && cache.type === 'filesystem') {
      cache.version = JSON.stringify([cache.version ?? null, 'build-gates', coreVersion, selected()]);
      if (configFile) {
        // Webpack has normalized the options by now. In Webpack 5.113 each
        // entry is { dependency, optional }, and a bare path makes storing
        // the cache fail. Match the form of the entries already there.
        const sample = Object.values(cache.buildDependencies ?? {}).flat()[0];
        const entry = typeof sample === 'object' && sample !== null
          ? { dependency: configFile, optional: false } : configFile;
        cache.buildDependencies = { ...cache.buildDependencies, buildGates: [entry] };
      }
    }
    // Rspack 2 normalizes its persistent cache with a string version and an
    // array of build dependencies. Without this it restores a module compiled
    // for another target.
    if (cache && cache.type === 'persistent') {
      cache.version = JSON.stringify([cache.version || null, 'build-gates', coreVersion, selected()]);
      if (configFile) cache.buildDependencies = [...(cache.buildDependencies ?? []), configFile];
    }

    const rule = { enforce: 'pre', test, include, exclude, loader };
    for (const key of Object.keys(rule)) if (rule[key] === undefined) delete rule[key];
    compiler.options.module.rules.push(rule);

    // { resolution, configFile } after a successful resolution, otherwise
    // { error, configFile } with the last known config file.
    let state = { configFile };
    const refresh = async () => {
      try {
        const resolution = await resolveBuildGatesFresh(inputs);
        if (state.resolution && resolution.target !== state.resolution.target) {
          throw new BuildGatesError(codes.CONFLICTING_INTEGRATION,
            'the target changed during a watch session; restart the build.',
            { file: resolution.configFile });
        }
        state = { resolution, configFile: resolution.configFile };
      } catch (error) {
        state = { error, configFile: error.configFile ?? error.file ?? state.configFile };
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
    compiler.hooks.watchRun.tapPromise(NAME, async watching => {
      const touched = [watching.modifiedFiles, watching.removedFiles]
        .some(files => files?.has(state.configFile));
      if (!state.resolution || state.error || touched) await refresh();
    });

    compiler.hooks.compilation.tap(NAME, compilation => {
      compiler.webpack.NormalModule.getCompilationHooks(compilation).loader
        .tap(NAME, context => { context[STATE] = state; });
    });

    // Fail the compilation itself on a resolution error, even when no module
    // uses Build Gates, and watch the config so fixing it rebuilds.
    compiler.hooks.thisCompilation.tap(NAME, compilation => {
      if (state.configFile) compilation.fileDependencies.add(state.configFile);
      if (state.error) compilation.errors.push(state.error);
      // With the manifest option, name the target in the output.
      if (!manifest) return;
      compilation.hooks.processAssets.tap({
        name: NAME, stage: compiler.webpack.Compilation.PROCESS_ASSETS_STAGE_ADDITIONAL,
      }, () => {
        if (!state.resolution) return;
        if (compilation.getAsset(manifest.fileName)) {
          compilation.errors.push(new BuildGatesError(codes.CONFLICTING_INTEGRATION,
            `the manifest file name ${JSON.stringify(manifest.fileName)} is already an output of this build; choose another fileName.`));
          return;
        }
        compilation.emitAsset(manifest.fileName, new compiler.webpack.sources.RawSource(
          serializeManifest(createManifest(state.resolution, manifest))));
      });
    });

    // Webpack emits despite module errors outside production mode. Never emit
    // a build that Build Gates rejected.
    compiler.hooks.shouldEmit.tap(NAME, compilation => {
      // Copy first: in Rspack 2.0.0, compilation.errors.some() misses errors
      // the array holds.
      if ([...compilation.errors].some(isBuildGatesError)) return false;
    });
  }
}
