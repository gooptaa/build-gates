// Loads a config module in a fresh worker thread, so the config and every
// module it imports are evaluated again (issue #67). Reports the value and
// the local files the config loaded, for hosts to watch. See loadConfigGraph.
import * as nodeModule from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parentPort, workerData } from 'node:worker_threads';

const loaded = new Set();

// Record every local file the config resolves, through import or require.
// Node documents these synchronous hooks (Stability 1.1 on Node 22, 1.2 from
// Node 24.13.1). Without them, only the config file itself is known.
try {
  nodeModule.registerHooks?.({
    resolve(specifier, context, next) {
      const result = next(specifier, context);
      if (result.url.startsWith('file:')) {
        const file = fileURLToPath(result.url.split(/[?#]/, 1)[0]);
        if (!/[\\/]node_modules[\\/]/.test(file)) loaded.add(file);
      }
      return result;
    },
  });
} catch {
  // Discovery is best effort; loading still works.
}

const dependencies = () => [...loaded].filter(file => file !== workerData);

try {
  const namespace = await import(pathToFileURL(workerData).href);
  if (!Object.hasOwn(namespace, 'default')) {
    parentPort.postMessage({ error: { kind: 'no-default' }, dependencies: dependencies() });
  } else {
    try {
      parentPort.postMessage({ value: namespace.default, dependencies: dependencies() });
    } catch (cause) {
      // A value with functions or other uncloneable parts.
      parentPort.postMessage({
        error: { kind: 'uncloneable', message: cause?.message ?? String(cause) }, dependencies: dependencies(),
      });
    }
  }
} catch (cause) {
  parentPort.postMessage({
    error: { kind: 'load', name: cause?.name, message: cause?.message ?? String(cause), code: cause?.code },
    dependencies: dependencies(),
  });
}
