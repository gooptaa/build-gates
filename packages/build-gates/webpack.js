import { fileURLToPath } from 'node:url';

import { BuildGatesError, codes, resolveBuildGates, resolveBuildGatesFresh } from '#core';

/** Shared with the loader, which reads the plugin's state from its context. */
export const STATE = Symbol.for('build-gates.webpack.state');
const APPLIED = Symbol.for('build-gates.webpack.applied');
const NAME = 'BuildGatesPlugin';
const loader = fileURLToPath(new URL('./webpack-loader.js', import.meta.url));
const optionKeys = new Set(['target', 'config', 'test', 'include', 'exclude']);

const isBuildGatesError = error => /^BG\d{3}$/.test(String(error?.error?.code ?? error?.code ?? ''));

/**
 * Webpack integration for Build Gates. The plugin resolves the config and the
 * target, adds a pre-loader that compiles predicates in matching modules, and
 * keys the persistent cache by target and config.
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
  }

  apply(compiler) {
    if (compiler[APPLIED]) {
      throw new BuildGatesError(codes.CONFLICTING_INTEGRATION,
        'BuildGatesPlugin is applied more than once to the same compiler.');
    }
    compiler[APPLIED] = true;

    const { target, config, test, include, exclude } = this.options;
    const inputs = { cwd: compiler.context, options: { target, config } };
    // { resolution, configFile } after a successful resolution, otherwise
    // { error, configFile } with the last known config file.
    let state;
    try {
      const resolution = resolveBuildGates(inputs);
      state = { resolution, configFile: resolution.configFile };
    } catch (error) {
      state = { error };
    }

    // The persistent cache must never return a module compiled for another
    // target, config, or Build Gates version.
    const { cache } = compiler.options;
    if (state.resolution && cache && cache.type === 'filesystem') {
      cache.version = JSON.stringify([cache.version ?? null, state.resolution.cacheKey]);
    }

    const rule = { enforce: 'pre', test, include, exclude, loader };
    for (const key of Object.keys(rule)) if (rule[key] === undefined) delete rule[key];
    compiler.options.module.rules.push(rule);

    // A single build fails before compiling anything.
    compiler.hooks.beforeRun.tap(NAME, () => {
      if (state.error) throw state.error;
    });

    // A watch build re-resolves after the config changes or a failure, and
    // reports failures per module so the watcher keeps running.
    compiler.hooks.watchRun.tapPromise(NAME, async watching => {
      const changed = watching.modifiedFiles;
      if (!state.error && !(changed && state.configFile && changed.has(state.configFile))) return;
      try {
        const resolution = await resolveBuildGatesFresh(inputs);
        if (state.resolution && resolution.target !== state.resolution.target) {
          throw new BuildGatesError(codes.CONFLICTING_INTEGRATION,
            'the target changed during a watch session; restart the build.');
        }
        state = { resolution, configFile: resolution.configFile };
      } catch (error) {
        state = { error, configFile: state.configFile ?? error.file };
      }
    });

    compiler.hooks.compilation.tap(NAME, compilation => {
      compiler.webpack.NormalModule.getCompilationHooks(compilation).loader
        .tap(NAME, context => { context[STATE] = state; });
    });

    // Webpack emits despite module errors outside production mode. Never emit
    // a build that Build Gates rejected.
    compiler.hooks.shouldEmit.tap(NAME, compilation => {
      if (compilation.errors.some(isBuildGatesError)) return false;
    });
  }
}
