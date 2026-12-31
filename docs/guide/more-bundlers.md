# Rsbuild, Rslib, Rolldown, tsdown and tsup

These run a supported bundler, so its plugin works in them. Set the environment with
`BUILD_GATES_TARGET`.

**Rsbuild** and **Rslib** run Rspack:

```js
// rsbuild.config.js
import { BuildGatesPlugin } from 'build-gates/webpack';

export default {
  source: { entry: { index: './src/index.ts' } },
  tools: {
    rspack: { plugins: [new BuildGatesPlugin()] },
  },
};
```

```js
// rslib.config.js
import { BuildGatesPlugin } from 'build-gates/webpack';

export default {
  lib: [{ format: 'esm' }, { format: 'cjs' }],
  tools: {
    rspack: { plugins: [new BuildGatesPlugin()] },
  },
};
```

**Rolldown** and **tsdown** run Rollup plugins:

```js
// rolldown.config.js
import { buildGates } from 'build-gates/rollup';

export default {
  input: 'src/index.ts',
  plugins: [buildGates()],
};
```

```js
// tsdown.config.js
import { buildGates } from 'build-gates/rollup';

export default {
  entry: ['src/index.ts'],
  format: ['esm', 'cjs'],
  plugins: [buildGates()],
};
```

**tsup** runs esbuild:

```js
// tsup.config.js
import { buildGates } from 'build-gates/esbuild';

export default {
  entry: ['src/index.ts'],
  format: ['esm', 'cjs'],
  minify: true, // Or treeshake: true. See below.
  esbuildPlugins: [buildGates()],
};
```

Without `minify` or `treeshake`, tsup keeps the other environment's code in an
expression such as `env('qa') ? a : b`, as `true ? a : b`.

**Keep `build-gates` in `devDependencies` if you compile with a plugin.** Rslib, tsdown
and tsup build libraries, and leave the imports of `dependencies` and
`peerDependencies` in the output. If `build-gates` is one of those and the plugin is
missing, **the build passes and ships the import**, which only fails when something
loads it. As a dev dependency, a missing plugin fails the build. If you can't move it,
make the tool bundle the import:

| Tool | Setting |
| --- | --- |
| Rslib | `autoExternal: false`, in each entry of `lib`. It bundles every other dependency too. |
| tsdown | `deps: { alwaysBundle: ['build-gates/compile-time'] }` |
| tsup | `noExternal: ['build-gates/compile-time']` |

Rslib with `bundle: false` never resolves imports, so there nothing fails without the
plugin. Check that output with `build-gates scan dist`.

A library that publishes its `env()` calls for each app to compile is the other way
around: it has no plugin, and leaving the import in is right. See
[sharing gated libraries](libraries.md).
