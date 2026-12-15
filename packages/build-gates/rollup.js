import { createPlugin } from './plugin-core.js';

/**
 * Rollup integration for Build Gates. Place it before TypeScript, JSX, and
 * resolution plugins.
 *
 * @param {{ target?: string, config?: string, include?: unknown, exclude?: unknown }} [options]
 */
export function buildGates(options = {}) {
  return createPlugin(options, { name: 'build-gates', host: 'Rollup' }).plugin;
}

/**
 * An `onwarn` handler for the supported Rollup profile. Stock Rollup only warns
 * about an unresolved import and emits it as an external dependency, so a
 * build with the Build Gates plugin removed would succeed. Configure this
 * handler independently of the plugin.
 */
export function failOnUnresolvedImport(warning, defaultHandler) {
  if (warning.code === 'UNRESOLVED_IMPORT') {
    throw Object.assign(new Error(warning.message), { code: warning.code });
  }
  defaultHandler(warning);
}
