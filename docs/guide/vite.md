# Vite and Vitest

```js
// vite.config.js
import { buildGates } from 'build-gates/vite';

export default { plugins: [buildGates()] };
```

`BUILD_GATES_TARGET=E3 vite build` builds E3, and `BUILD_GATES_TARGET=E3 vite`
serves it. Editing the config while the dev server runs recompiles the modules
that use Build Gates. Vitest runs the plugins from the same config, so
`BUILD_GATES_TARGET=E3 vitest run` tests the code compiled for E3.

Vite builds a worker with its own plugins. If a worker uses `env()`, add the
plugin there too:

```js
export default { plugins: [buildGates()], worker: { plugins: () => [buildGates()] } };
```

Give both the same target and config, or the build fails with `BG301`.
