import { createPlugin } from './plugin-core.js';

/**
 * Vite integration for Build Gates. Runs before Vite's own transforms in dev
 * and build, and reloads the config when it changes in the dev server.
 *
 * @param {{ target?: string, config?: string, include?: unknown, exclude?: unknown }} [options]
 */
export function buildGates(options = {}) {
  const { plugin, context, refresh, compiled, getState, cacheKeyFor } = createPlugin(options, { name: 'build-gates' });
  /** The Vitest instance, when the plugin runs in Vitest. */
  let vitest;
  /** The dev server's file watcher, when there is one. */
  let watcher;
  return {
    ...plugin,
    enforce: 'pre',

    configResolved(config) {
      context.cwd = config.root;
    },

    // The config is located in buildStart, after configureServer. Watch it
    // even when it is outside the root, such as at a monorepo's top level.
    async buildStart(...args) {
      try {
        await plugin.buildStart.apply(this, args);
      } finally {
        const { configFile } = getState();
        if (watcher && configFile) watcher.add(configFile);
      }
    },

    // Vitest's fsModuleCache reuses transformed modules across runs and
    // processes, keyed by plugin names but not their options. Add the target
    // and config to the key of every module Build Gates compiles.
    configureVitest(context) {
      vitest = context.vitest;
      const define = context.defineCacheKeyGenerator ?? context.experimental_defineCacheKeyGenerator;
      define?.(({ id, sourceCode }) => {
        const key = cacheKeyFor(id, sourceCode);
        // A module read from the cache is never transformed: remember it here
        // so that a config edit still invalidates it.
        if (key !== undefined) compiled.add(id);
        return key;
      });
    },

    configureServer(server) {
      ({ watcher } = server);
      // Vitest turns off HMR, so hotUpdate does not run. When the config is
      // edited, deleted, or recreated, report every compiled module as changed
      // instead: Vitest then invalidates it, including its fsModuleCache
      // entry, and reruns the tests that import it. Its transform re-reads the
      // config.
      const configEvents = new Set(['change', 'unlink', 'add']);
      watcher.on('all', (event, file) => {
        if (!configEvents.has(event) || file !== getState().configFile) return;
        // On Linux the watcher drops a deleted file outside the watched root.
        // Adding the missing path again watches for it to be recreated.
        if (event === 'unlink') watcher.add(file);
        if (!vitest) return;
        for (const id of compiled) watcher.emit('change', id.split('?', 1)[0]);
      });
    },

    // A config edit changes every compiled module: re-resolve, invalidate the
    // modules that use Build Gates, and reload the page.
    async hotUpdate({ file }) {
      if (file !== getState().configFile) return;
      await refresh();
      const { moduleGraph } = this.environment;
      for (const id of compiled) {
        const module = moduleGraph.getModuleById(id);
        if (module) moduleGraph.invalidateModule(module);
      }
      this.environment.hot.send({ type: 'full-reload' });
      return [];
    },
  };
}
