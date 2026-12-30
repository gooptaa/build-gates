// Jest integration: a transformer that compiles modules that use Build Gates,
// then hands every module to the transformer the project already uses.
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

import {
  coreVersion, mentionsSpecifier, referencesCompileTime, transform,
} from '#core';

import { createSession } from './plugin-core.js';

const optionKeys = new Set(['target', 'config', 'transformer', 'transformerOptions']);
const warned = new Set();

function parseOptions(options = {}) {
  if (options === null || typeof options !== 'object' || Array.isArray(options)) {
    throw new TypeError('build-gates/jest options must be an object.');
  }
  const unknown = Object.keys(options).filter(key => !optionKeys.has(key));
  if (unknown.length > 0) {
    throw new TypeError(`Unknown build-gates/jest options: ${unknown.join(', ')}.`);
  }
  const { transformer = 'babel-jest', transformerOptions = {} } = options;
  if (typeof transformer !== 'string' || transformer === '') {
    throw new TypeError('The build-gates/jest transformer option must be a module name or path.');
  }
  return { target: options.target, config: options.config, transformer, transformerOptions };
}

/** Load a Jest transformer the way Jest does, from the working directory. */
async function loadTransformer(name, options) {
  const resolved = createRequire(join(process.cwd(), 'package.json')).resolve(name);
  const module = await import(pathToFileURL(resolved).href);
  let exported = module.default ?? module;
  // import() gives a CommonJS module's exports as the default. One compiled
  // from an ES module, such as ts-jest, has its own default inside (#166).
  if (exported.__esModule && exported.default) exported = exported.default;
  const factory = exported.createTransformer ?? module.createTransformer;
  const transformer = typeof factory === 'function' ? await factory(options) : exported;
  if (typeof transformer.process !== 'function' && typeof transformer.processAsync !== 'function') {
    throw new TypeError(`The build-gates/jest transformer ${name} has no process or processAsync method.`);
  }
  return transformer;
}

const hash = (...parts) => {
  const digest = createHash('sha256');
  for (const part of parts) digest.update(String(part)).update('\0');
  return digest.digest('hex');
};

/** Code with its source map inline, which Babel and SWC read and chain by default. */
function withInlineMap({ code, map }) {
  if (!map) return code;
  // Split so that tools scanning this file do not take it for its own map.
  const comment = ['//#', 'sourceMappingURL=data:application/json;charset=utf-8;base64,'].join(' ');
  return `${code}\n${comment}${Buffer.from(JSON.stringify(map)).toString('base64')}\n`;
}

/**
 * Jest calls this once per test file. The config is read fresh each time, so
 * every test file, including reruns in watch mode, uses the current config.
 * A resolution error fails only the modules that use Build Gates.
 */
export async function createTransformer(options) {
  const { target, config, transformer: name, transformerOptions } = parseOptions(options);
  const session = createSession({ target, config });
  await session.refresh();
  const { resolution, error } = session.getState();
  // Jest has no warning channel for transformers. Warn once per process: Jest
  // creates a transformer for each test file.
  for (const message of resolution?.warnings ?? []) {
    if (warned.has(message)) continue;
    warned.add(message);
    console.warn(message);
  }
  const downstream = await loadTransformer(name, transformerOptions);

  const uses = mentionsSpecifier;
  // Jest passes this transformer's options; the downstream gets its own.
  const forward = jestOptions => ({ ...jestOptions, transformerConfig: transformerOptions });

  function compile(source, filename) {
    if (!uses(source)) return source;
    // A failed resolution fails only modules that refer to the compile-time
    // API, not ones that merely mention it in a comment or string.
    if (error) {
      if (referencesCompileTime(source, filename)) throw error;
      return source;
    }
    const result = transform(source, { filename, resolution });
    // null: a module that only mentions the specifier and that Build Gates
    // cannot parse is passed on unchanged (#70).
    return result ? withInlineMap(result) : source;
  }

  // The default key Jest builds for a transformer without getCacheKey.
  const defaultKey = (source, filename, jestOptions) =>
    hash(source, filename, jestOptions.configString, jestOptions.instrument ? 'instrument' : '');

  function cacheKey(source, filename, downstreamKey) {
    const gates = !uses(source) ? 'unused'
      : resolution ? JSON.stringify(resolution.cacheKey)
        : `error:${error?.code}:${error?.message}`;
    return hash('build-gates/jest', coreVersion, name, gates, downstreamKey);
  }

  return {
    canInstrument: Boolean(downstream.canInstrument),

    getCacheKey(source, filename, jestOptions) {
      const key = downstream.getCacheKey
        ? downstream.getCacheKey(source, filename, forward(jestOptions))
        : defaultKey(source, filename, jestOptions);
      return cacheKey(source, filename, key);
    },

    async getCacheKeyAsync(source, filename, jestOptions) {
      const getKey = downstream.getCacheKeyAsync ?? downstream.getCacheKey;
      const key = getKey
        ? await getKey.call(downstream, source, filename, forward(jestOptions))
        : defaultKey(source, filename, jestOptions);
      return cacheKey(source, filename, key);
    },

    process(source, filename, jestOptions) {
      if (typeof downstream.process !== 'function') {
        throw new TypeError(`The build-gates/jest transformer ${name} only supports asynchronous transforms; run Jest in ESM mode.`);
      }
      return downstream.process(compile(source, filename), filename, forward(jestOptions));
    },

    async processAsync(source, filename, jestOptions) {
      const process = downstream.processAsync ?? downstream.process;
      return process.call(downstream, compile(source, filename), filename, forward(jestOptions));
    },
  };
}

export default { createTransformer };
