import { BuildGatesError, codes } from '#core';

import { createPlugin, duplicatePlugins } from './plugin-core.js';

/**
 * Vite's watcher drops a change to a file within 50 ms of the previous one,
 * so a config saved twice in quick succession, as format-on-save can, would
 * leave modules compiled for the first save. After each config event, check
 * again once that window has passed. Vite does not document the window (ADR 0015), so
 * check once more later in case it grows.
 */
const RECHECK_MS = [100, 1000];

/**
 * Vite integration for Build Gates. Runs before Vite's own transforms in dev
 * and build, and reloads the config when it changes in the dev server.
 *
 * @param {{ target?: string, config?: string, include?: unknown, exclude?: unknown }} [options]
 */
export function buildGates(options = {}) {
  const { plugin, context, refresh, isCurrent, compiled, getState, cacheKeyFor } =
    createPlugin(options, { name: 'build-gates', host: 'Vite' });
  /** The Vitest instance, when the plugin runs in Vitest. */
  let vitest;
  /** The dev server's file watcher, when there is one. */
  let watcher;
  /** Whether a file is the config or one of the files it imports. */
  const isConfigInput = file => (getState().files ?? []).includes(file);

  /**
   * Run `reload` again, after the watcher's throttle window, if the config's
   * contents changed since they were last read: a change event was dropped.
   */
  function recheck(reload) {
    for (const delay of RECHECK_MS) {
      setTimeout(() => {
        if (!isCurrent()) reload();
      }, delay).unref();
    }
  }

  /**
   * In Vitest: re-resolve, then report every compiled module as changed
   * through Vitest's watcher API, so Vitest invalidates it in every project,
   * including its fsModuleCache entry, and reruns the tests that import it.
   */
  async function rerunCompiled() {
    await refresh();
    for (const id of compiled) vitest.watcher.onFileChange(id.split('?', 1)[0]);
    recheck(rerunCompiled);
  }

  /** In the dev server: re-resolve, invalidate the modules that use Build Gates, and reload the page. */
  async function reloadConfig(environment) {
    await refresh();
    const { moduleGraph } = environment;
    for (const id of compiled) {
      const module = moduleGraph.getModuleById(id);
      if (module) moduleGraph.invalidateModule(module);
    }
    environment.hot.send({ type: 'full-reload' });
    recheck(() => reloadConfig(environment).catch(() => {}));
  }
  return {
    ...plugin,
    enforce: 'pre',

    // The dev server's buildStart is not given the plugins, so check here:
    // this fails vite build, the dev server, and Vitest alike.
    configResolved(config) {
      const duplicate = duplicatePlugins('Vite', config.plugins);
      if (duplicate) throw duplicate;
      context.cwd = config.root;
    },

    // The config is located in buildStart, after configureServer. Watch it
    // and the files it imports even when they are outside the root, such as
    // at a monorepo's top level.
    async buildStart(...args) {
      try {
        await plugin.buildStart.apply(this, args);
      } finally {
        if (watcher) for (const file of getState().files ?? []) watcher.add(file);
      }
    },

    // Vitest's fsModuleCache reuses transformed modules across runs and
    // processes, keyed by plugin names but not their options. Add the target
    // and config to the key of every module Build Gates compiles.
    configureVitest(context) {
      vitest = context.vitest;
      // Without the generator, a cached module would be reused for another
      // target, so fail instead of running without it.
      if (typeof context.defineCacheKeyGenerator !== 'function' || typeof vitest?.watcher?.onFileChange !== 'function') {
        throw new BuildGatesError(codes.CONFLICTING_INTEGRATION,
          'this Vitest does not provide defineCacheKeyGenerator and watcher.onFileChange, which the ' +
          'Build Gates plugin needs to key and invalidate compiled modules. Use a supported Vitest version.');
      }
      context.defineCacheKeyGenerator(({ id, sourceCode }) => {
        const key = cacheKeyFor(id, sourceCode);
        // A module read from the cache is never transformed: remember it here
        // so that a config edit still invalidates it.
        if (key !== undefined) compiled.add(id);
        return key;
      });
    },

    configureServer(server) {
      ({ watcher } = server);
      // Vitest turns off HMR, so hotUpdate does not run. When the config or a
      // file it imports is edited, deleted, or recreated, report every
      // compiled module as changed instead. Its transform re-reads the config.
      const configEvents = new Set(['change', 'unlink', 'add']);
      watcher.on('all', (event, file) => {
        if (!configEvents.has(event) || !isConfigInput(file)) return;
        // On Linux the watcher drops a deleted file outside the watched root.
        // Adding the missing path again watches for it to be recreated.
        if (event === 'unlink') watcher.add(file);
        if (vitest) void rerunCompiled();
      });
    },

    // An edit to the config or a file it imports changes every compiled module.
    async hotUpdate({ file }) {
      if (!isConfigInput(file)) return;
      await reloadConfig(this.environment);
      return [];
    },
  };
}
