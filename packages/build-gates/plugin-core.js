// The Rollup-compatible plugin shared by build-gates/rollup and build-gates/vite.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

import {
  BuildGatesError, COMPILE_TIME_SPECIFIER, codes, resolveBuildGatesFresh, transform,
} from '#core';

const optionKeys = new Set(['target', 'config', 'include', 'exclude']);
const defaults = { include: /\.[cm]?[jt]sx?$/, exclude: /[\\/]node_modules[\\/]/ };

/** A content hash of the config file, or 'missing'. */
function fingerprint(file) {
  if (!file) return undefined;
  try {
    return createHash('sha256').update(readFileSync(file)).digest('hex');
  } catch {
    return 'missing';
  }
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
 * @param {{ target?: string, config?: string, include?: unknown, exclude?: unknown }} options
 * @param {{ name: string }} host
 */
export function createPlugin(options, { name }) {
  if (options === null || typeof options !== 'object' || Array.isArray(options)) {
    throw new TypeError('Build Gates plugin options must be an object.');
  }
  const unknown = Object.keys(options).filter(key => !optionKeys.has(key));
  if (unknown.length > 0) {
    throw new TypeError(`Unknown Build Gates plugin options: ${unknown.join(', ')}.`);
  }
  const { target, config } = options;
  const include = toMatcher(options.include ?? defaults.include, 'include');
  const exclude = toMatcher(options.exclude ?? defaults.exclude, 'exclude');

  // { resolution, configFile, fingerprint } after a successful resolution,
  // otherwise { error, configFile, fingerprint } with the last known config
  // file. The fingerprint is the config's content hash when it was read.
  let state = {};
  const context = { cwd: process.cwd() };
  const compiled = new Set();
  let inflight;

  async function resolveNow() {
    // Hash before reading, so an edit during the read is seen as a change.
    const before = { file: state.configFile, hash: fingerprint(state.configFile) };
    const hashOf = file => (file === before.file ? before.hash : fingerprint(file));
    try {
      const resolution = await resolveBuildGatesFresh({ cwd: context.cwd, options: { target, config } });
      if (state.resolution && resolution.target !== state.resolution.target) {
        throw new BuildGatesError(codes.CONFLICTING_INTEGRATION,
          'the target changed during a watch session; restart the build.',
          { file: resolution.configFile });
      }
      state = { resolution, configFile: resolution.configFile, fingerprint: hashOf(resolution.configFile) };
    } catch (error) {
      const configFile = error.configFile ?? error.file ?? state.configFile;
      state = { error, configFile, fingerprint: hashOf(configFile) };
    }
  }

  /** Re-resolve; concurrent callers share one resolution. */
  function refresh() {
    inflight ??= resolveNow().finally(() => { inflight = undefined; });
    return inflight;
  }

  /**
   * Re-resolve if the config file's contents changed since it was read. This
   * keeps long-lived dev servers correct without relying on watcher events.
   */
  async function ensureCurrent() {
    if (inflight) await inflight;
    if (state.configFile && fingerprint(state.configFile) !== state.fingerprint) await refresh();
  }

  const plugin = {
    name,

    // Every build, and every watch rebuild, reads the current config and fails
    // before transforming anything if the config or target is invalid.
    async buildStart() {
      await refresh();
      if (state.configFile) this.addWatchFile(state.configFile);
      if (state.error) this.error(state.error);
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
      if (!code.includes(COMPILE_TIME_SPECIFIER)) return null;

      compiled.add(id);
      await ensureCurrent();
      // Modules that use Build Gates depend on the config: editing it rebuilds them.
      if (state.configFile) this.addWatchFile(state.configFile);
      if (state.error) this.error(state.error);
      if (!state.resolution) {
        this.error(new BuildGatesError(codes.CONFLICTING_INTEGRATION,
          'the Build Gates plugin transformed a module before buildStart resolved a target.', { file }));
      }
      let result;
      try {
        result = transform(code, { filename: file, resolution: state.resolution });
      } catch (error) {
        this.error(error);
      }
      return { code: result.code, map: result.map, meta: { buildGates: { cacheKey: state.resolution.cacheKey } } };
    },

    // Rollup's cache option reuses transformed modules across builds. Never
    // reuse one compiled for another target, config, or Build Gates version.
    // Rollup passes the transformed code here, so the module's meta records
    // whether Build Gates compiled it. This is a first-result hook: return
    // null otherwise, so later plugins can still request recompilation.
    shouldTransformCachedModule({ meta }) {
      const cacheKey = meta?.buildGates?.cacheKey;
      return cacheKey !== undefined && cacheKey !== state.resolution?.cacheKey ? true : null;
    },
  };

  return { plugin, context, refresh, compiled, getState: () => state };
}
