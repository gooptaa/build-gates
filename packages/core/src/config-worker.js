// Loads a config module in a fresh worker thread, so the config and every
// module it imports are evaluated again (issue #67). Reports the value and
// the local files the config loaded, with a hash of each, for hosts to watch.
// See loadConfigGraph.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import * as nodeModule from 'node:module';
import { fileURLToPath } from 'node:url';
import { parentPort, workerData } from 'node:worker_threads';

/** Named, as the config and Node's own watch mode can send messages here too. */
const send = result => parentPort.postMessage({ buildGatesConfig: result });

/** Each local file the config resolved, with a hash of its contents or 'missing'. */
const loaded = new Map();

const localFile = url => {
  if (!url?.startsWith('file:')) return undefined;
  const file = fileURLToPath(url.split(/[?#]/, 1)[0]);
  return /[\\/]node_modules[\\/]/.test(file) ? undefined : file;
};

const hashFile = file => {
  try {
    return createHash('sha256').update(readFileSync(file)).digest('hex');
  } catch {
    return 'missing';
  }
};

// Record every local file the config loads, through import or require. Node
// documents these synchronous hooks (Stability 1.1 on Node 22, 1.2 from Node
// 24.13.1). Without them, only the config file itself is known.
try {
  nodeModule.registerHooks?.({
    resolve(specifier, context, next) {
      let result;
      try {
        result = next(specifier, context);
      } catch (error) {
        // A relative or absolute import that does not resolve, such as a
        // deleted file: watch for it to come back.
        if (/^(?:\.{1,2}\/|\/|file:)/.test(specifier) && context.parentURL) {
          const file = localFile(new URL(specifier, context.parentURL).href);
          if (file && !loaded.has(file)) loaded.set(file, 'missing');
        }
        throw error;
      }
      const file = localFile(result.url);
      if (file && !loaded.has(file)) loaded.set(file, 'missing');
      return result;
    },
    load(url, context, next) {
      // Hash the file before Node reads it: an edit after this point makes
      // the recorded hash differ, so the next load sees the change.
      const file = localFile(url);
      if (file) loaded.set(file, hashFile(file));
      return next(url, context);
    },
  });
} catch {
  // Discovery is best effort; loading still works.
}

const files = () => [...loaded];

try {
  // Load the config as the synchronous loader does, with require, so the two
  // agree on every config. Under Yarn Plug'n'Play, import() of an ES module
  // config in a package without "type" goes through PnP's CommonJS path and
  // fails as a require(esm) cycle (issue #78); require loads it directly.
  const exports = nodeModule.createRequire(import.meta.url)(workerData);
  const isNamespace = exports?.[Symbol.toStringTag] === 'Module';
  if (isNamespace && !Object.hasOwn(exports, 'default')) {
    send({ error: { kind: 'no-default' }, files: files() });
  } else {
    try {
      send({ value: isNamespace ? exports.default : exports, files: files() });
    } catch (cause) {
      // A value with functions or other uncloneable parts.
      send({
        error: { kind: 'uncloneable', message: cause?.message ?? String(cause) }, files: files(),
      });
    }
  }
} catch (cause) {
  send({
    error: { kind: 'load', name: cause?.name, message: cause?.message ?? String(cause), code: cause?.code },
    files: files(),
  });
}
