import { createPlugin } from './plugin-core.js';

/**
 * Vite integration for Build Gates. Runs before Vite's own transforms in dev
 * and build, and reloads the config when it changes in the dev server.
 *
 * @param {{ target?: string, config?: string, include?: unknown, exclude?: unknown }} [options]
 */
export function buildGates(options = {}) {
  const { plugin, context, refresh, compiled, getState } = createPlugin(options, { name: 'build-gates' });
  return {
    ...plugin,
    enforce: 'pre',

    configResolved(config) {
      context.cwd = config.root;
    },

    configureServer(server) {
      const { configFile } = getState();
      if (configFile) server.watcher.add(configFile);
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
