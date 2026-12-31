# Setting up Build Gates

Build Gates needs three things: a config that lists your environments, the
plugin for your build tool, and a target for each build. This page covers each
supported tool. The [examples](../../examples) are complete projects for each.

Supported versions: Node `^22.18.0 || ^24.11.0 || ^26.13.0`, Webpack `^5.101.0`, Rspack
`^2.2.0`, Rollup `^4.0.0 || ^5.0.0` (Rollup 5 itself requires Node 22.22.0),
Vite `^7.0.0 || ^8.0.0`, Vitest `^5.1.2`,
esbuild `^0.25.0 || ^0.26.0 || ^0.27.0 || ^0.28.0`,
Jest `^29.0.0 || ^30.2.0`, and
optionally ESLint `^9.0.0 || ^10.0.0`.
See [compatibility](../compatibility.md#supported-versions) for what is tested.

```sh
npm install --save-dev build-gates@beta
```

Build Gates is in beta: the API may change before 1.0.0, which will follow the
[stability policy](stability.md). Pin the exact version you install.

## Start with `init`

```sh
npx build-gates init
```

It asks for the names of your environments and writes `build-gates.config.js`, or `.mjs`
if your package isn't an ES module package. Then it prints the code to add for each
build and test tool in your `package.json`, and for Nx or Turborepo. It edits no
existing file. In a script, name the environments:
`build-gates init --environments dev,qa,prod`.

You can run it again at any time: it uses the config that is there, and prints only
what is still missing. The rest of this page explains each part.

## The config

```js
// build-gates.config.js
import { defineConfig } from 'build-gates/config';

export default defineConfig({ environments: ['E0', 'E1', 'E2', 'E3'] });
```

`environments` lists every name `env()` may test, compared exactly: `prod` and
`PROD` are different names. Build Gates finds the config by looking in the
working directory and then each parent, the first `build-gates.config.js`,
`.mjs`, `.cjs`, or a `"build-gates"` key in `package.json`. Pass `config` to
the plugin, or `--config` to the CLI, to name the file instead.

The config is code that runs during the build. It is loaded synchronously, so
an ES module config cannot use top-level `await`.

Watch sessions and dev servers reload the config when it, or a local file it
imports or requires, changes, and rebuild with the new values. Files under
`node_modules`, files the config reads some other way, such as with
`readFileSync`, and environment variables it reads aren't watched: after
changing one, restart. The config is evaluated again only when it or a file
it loaded changes.

### Groups

When related targets come in families, name each family once in `groups`
instead of repeating its list in every `env()` call:

```js
export default defineConfig({
  environments: ['DEV', 'QA', 'E3-A', 'E3-B'],
  groups: { E3: ['E3-A', 'E3-B'], TEST: ['DEV', 'QA'] },
});
```

`env('E3')` is then true in E3-A and E3-B builds, and `env('E3', 'DEV')` in
those and DEV. Each group lists one or more environments; a group cannot list
another group, and its name cannot also be an environment's. A group is not a
target: a build is still for exactly one environment, and `--target E3` fails
with `BG002`. With `defineConfig`, TypeScript flags a group member that is not
in `environments` while you type.

Editing a group changes what modules compile to without changing the target,
so it invalidates the same caches as any config edit, and the
[build manifest](#recording-the-target-in-the-output) records the groups.
[examples/groups](../../examples/groups/README.md) builds this config with
Webpack.

## The target

Each build has exactly one target. The first of these that is set decides:

1. `--target` on the `build-gates` CLI. The commands that `build-gates test`
   runs receive it as the `BUILD_GATES_CLI_TARGET` environment variable.
2. The plugin's `target` option.
3. The `BUILD_GATES_TARGET` environment variable.

The way to set a variable depends on the shell. These docs show the first form:

| Shell | Build E3 |
| --- | --- |
| macOS, Linux, Git Bash | `BUILD_GATES_TARGET=E3 npx vite build` |
| PowerShell | `$env:BUILD_GATES_TARGET = 'E3'; npx vite build` |
| Windows Command Prompt | `set "BUILD_GATES_TARGET=E3" && npx vite build` |

In PowerShell and the Command Prompt the variable stays set for later commands in that
window. npm runs the scripts in `package.json` with the Command Prompt on Windows, so
the first form fails there. For a script that works everywhere, set the target
through your build tool, such as `webpack --env target=E3`, or use
[cross-env](https://www.npmjs.com/package/cross-env).

There is no default. A build with no target fails with `BG001`, and a target
the config does not list fails with `BG002`.

The CLI target outranks the plugin option even in a process the CLI started,
so that a config with `target: 'E0'` cannot turn
`build-gates test --all-targets` into four runs of E0
([ADR 0008](../adr/0008-cli.md)). So a build nested inside
`build-gates test`, such as a test that builds a fixture for one environment,
gets the run's target, not the one it names. Build it with both variables that
`build-gates test` sets removed, for example
`env -u BUILD_GATES_CLI_TARGET -u BUILD_GATES_TARGET node build.mjs`, and give
it its own target. Don't set `BUILD_GATES_CLI_TARGET` yourself either: left in
a shell, it overrides the target of every build run from there.

When a lower source names a different target than the one that decides, the
build warns with `BG007` and names both, in the host's own warning output.
That includes a plugin option that overrides `BUILD_GATES_TARGET`, so a build
in `build-gates test` with a pinned option warns for each target that differs.
A `--target` flag doesn't warn: you passed it. The
[manifest](#recording-the-target-in-the-output) records the override too.

## Monorepos and task-runner caches

**One config per app.** The config search stops at the first directory with
a config, so in a workspace with a config at its root, an app without one of
its own uses the root's environments. Give each app its own config, or name
it with the plugin's `config` option or the CLI's `--config`.

**Compile libraries in the app.** A library built on its own with Build
Gates, such as an Nx buildable library or a package published already
compiled, has no `env()` call left: its branches are fixed to the target it
was built for. Publish or link libraries with their `env()` calls in place,
and let each app compile them. `build-gates doctor` warns about a workspace
package that builds with a Build Gates plugin when another package depends
on it or Nx marks it a library; it reads config file names and imports, so
a config that only runs tests under another name can trip it. A build fails with `BG302` when it bundles a
library compiled for another target or config, when the library's
`build-gates.json` is beside its output or the stamp comment Build Gates adds
to each compiled module survived its build. Neither survives every build: a
package that leaves out its manifest and was minified carries no record, and
a dependency the build leaves external, as a Vite SSR build does with
`node_modules`, is never checked
([what Build Gates guarantees](guarantees.md#what-build-gates-relies-on)). A workspace package linked from outside
`node_modules` is compiled by default. A package installed into
`node_modules` is skipped, so the build fails resolving
`build-gates/compile-time` until you name the package in the plugin's
`packages` option, such as `packages: ['@acme/ui']`. See
[sharing gated libraries](libraries.md).

**Cache by target.** Each plugin's own cache, such as Webpack's persistent
cache, already depends on the target and the config. A task runner that
replays a task's output from its own cache, such as Nx or Turborepo, knows
only the inputs you declare. If the target is not one of them, the runner can
restore an E2 build for an E3 job. Declare the target and the config file as
inputs, and write each target to its own output directory. For a target set
in `BUILD_GATES_TARGET`, in an Nx target:

```jsonc
"inputs": ["default", { "env": "BUILD_GATES_TARGET" }, "{projectRoot}/build-gates.config.js"],
"outputs": ["{workspaceRoot}/dist/{projectRoot}"]
```

and in a Turborepo task:

```jsonc
"env": ["BUILD_GATES_TARGET"],
"inputs": ["$TURBO_DEFAULT$", "build-gates.config.js"],
"outputs": ["dist/**"]
```

Here the output directory has to include the target, such as
`dist/E3`, set in the build: Turborepo restores a cached build over the
directory without removing other files, so in one shared directory an E2
restore leaves the E3 build's files beside it. A target passed as a
command-line argument is part of the command, which both runners hash. If the
config imports other files, declare those too.

These inputs name a config in the app's own directory. For an app that uses
the workspace root's config, declare that file instead:
`"{workspaceRoot}/build-gates.config.js"` in Nx, and
`"$TURBO_ROOT$/build-gates.config.js"` in Turborepo. The per-app path names a
file that does not exist, so an edit to the config in effect changes no
input, and the runner restores a build compiled under the old config.

`build-gates doctor`, run in an app's directory, checks these inputs: for
each task that has `BUILD_GATES_TARGET` as an input, it warns when no input
covers the config or a local file the config imports, and names the input to
add. It reads the runner's JSON files and does not run the runner, so it
cannot see tasks a plugin infers.

Both forms are tested, for an app with its own config and for one that uses
the root's. In each, an E3 run after an E2 run rebuilds, the same
target again restores from the cache, and a config edit rebuilds. Without the
`env` input, Nx restores the E2 build for an E3 run. Turborepo's default
strict env mode keeps an undeclared variable from the task, so the build fails
with `BG001`, but with the target in `passThroughEnv`, or with
`--env-mode=loose`, it does not change the cache key, and Turborepo restores
the E2 build. Outside a git repository, Turborepo still needs a `.gitignore`
that lists the outputs, or each build's output is an input of the next.

The packages work under pnpm's isolated layout, with hoisting off, under
Yarn Plug'n'Play, and installed by Bun, in a workspace where each app has its
own config. With Bun, the hosts run on Node; Bun's runtime and bundler are
not tested.
Under Plug'n'Play, Webpack and Vite are tested; see
[compatibility](../compatibility.md#yarn-plugnplay). On Node 22.23,
Webpack's `filesystem` cache crashes under Plug'n'Play with or without Build
Gates; use Node 24 or a memory cache there.

## Module Federation

A Webpack or Rspack Module Federation host and each of its remotes are separate builds,
each with its own target. Each build holds only its own target's code: the
remote entry, its chunks, and the host. Build and deploy them all for the
same target. Nothing at run time checks that a host and its remotes match.

A module in `shared` that uses `env()` runs one copy at run time. The copy
comes from whichever container wins the share scope, so a host built for E3
that loads a remote built for E2 can run the E2 copy. Scanning the host's own
output does not show this. Keep the manifest that every build writes, and verify
each one where you deploy it:

```sh
npx build-gates report --verify remote/build-gates.json --target E3
```

Rspack's `ModuleFederationPlugin` needs `@module-federation/runtime-tools`
installed. By default the Webpack plugin skips `node_modules`, so a published package in
`shared` is compiled only if its [`packages` option](libraries.md) names it. A workspace package that the package manager links
from outside `node_modules` is compiled.

## Webpack

```js
// webpack.config.js
import { BuildGatesPlugin } from 'build-gates/webpack';

export default (env = {}) => ({
  mode: 'production',
  entry: './src/index.js',
  plugins: [new BuildGatesPlugin({ target: env.target })],
});
```

`webpack --env target=E3` builds E3. The plugin adds its loader as a pre-loader,
so it sees your source before `babel-loader`, `ts-loader`, or other loaders. It keys Webpack's
persistent cache by the target and the config's value, and adds the config file to its build
dependencies, so a config that reads an environment variable or a file is keyed by what it
returns. Do not add the loader yourself.

Each target gets its own persistent cache: the plugin appends the target to
`cache.name`, with `-build-gates-E3` for E3, so switching between targets
reuses each one's modules. A `cacheLocation` you set yourself stays one cache.
It is still keyed by the target, so it is never wrong, but every change of
target rebuilds every module. Leave it unset, or set `cacheDirectory` instead.
Builds that run at the same time, such as one job per target in CI, should
use a separate `cacheDirectory` each: concurrent builds in one cache
directory have hung Webpack and crashed Rspack, with or without Build Gates.

## Rspack

Rspack 2.2 and later run the Webpack plugin:

```js
// rspack.config.js
import { BuildGatesPlugin } from 'build-gates/webpack';

export default (env = {}) => ({
  mode: 'production',
  entry: './src/index.js',
  cache: { type: 'persistent' },
  plugins: [new BuildGatesPlugin({ target: env.target })],
});
```

`rspack build --env=target=E3` builds E3; Rspack's CLI rejects
`--env target=E3`. The plugin keys the persistent cache by the target and the
config's value, and adds the config file to its build dependencies, so a build
never reuses modules compiled for another target or config. As with Webpack,
each target gets its own cache under `cache.storage.directory`, unless you set
`cache.storage.location`; give concurrent builds a directory each. See [examples/rspack](../../examples/rspack/README.md).

## Rollup

```js
// rollup.config.js
import { nodeResolve } from '@rollup/plugin-node-resolve';
import { buildGates, failOnUnresolvedImport } from 'build-gates/rollup';

export default (args = {}) => ({
  input: 'src/index.js',
  output: { file: 'dist/main.js', format: 'es' },
  plugins: [buildGates({ target: args.configTarget }), nodeResolve()],
  onwarn: failOnUnresolvedImport,
});
```

`rollup -c --configTarget E3` builds E3. Put `buildGates()` before plugins that
compile TypeScript or JSX. Keep `onwarn: failOnUnresolvedImport`: Rollup on
its own only warns about an import it cannot resolve, and still writes the
bundle, so without it a missing plugin would not fail the build.

## Vite and Vitest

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

## esbuild

```js
// build.mjs
import * as esbuild from 'esbuild';
import { buildGates } from 'build-gates/esbuild';

await esbuild.build({
  entryPoints: ['src/index.js'],
  outfile: 'dist/main.js',
  bundle: true,
  minify: true,
  plugins: [buildGates({ target: process.env.TARGET })],
});
```

`bundle: true` is required. Put `buildGates()` before plugins that load
JavaScript or TypeScript files.

## Next.js

Next.js 16 works with Webpack, **not with Turbopack**, its default. Turbopack has no
plugins, and Build Gates needs one to key caches by environment and to check what gets
bundled. Without `--webpack`, a build that uses `env()` fails.

```js
// next.config.mjs
import { BuildGatesPlugin } from 'build-gates/webpack';

const target = process.env.BUILD_GATES_TARGET;

export default {
  distDir: target ? `.next/${target}` : '.next',
  webpack(config) {
    config.plugins.push(new BuildGatesPlugin());
    return config;
  },
};
```

```sh
BUILD_GATES_TARGET=qa npx next build --webpack
BUILD_GATES_TARGET=qa npx next start
```

`env()` works in server and client components, routes, the `pages` directory, the edge
runtime and `proxy.ts`, and with `next dev --webpack`.

**Give each environment its own `distDir`,** as above, and set `BUILD_GATES_TARGET` for
`next start` too, so that it finds the build. Next.js keeps the results of `fetch` and
`unstable_cache` in `cache` under that directory, and reuses them in the next build. In
one shared directory, a `prod` build can ship **data that `qa` code computed**, and
neither the build nor `build-gates scan` can tell. If your host needs `.next`, or your CI
restores `.next/cache`, use a separate cache for each environment.

To check a build, pass its whole directory:
`npx build-gates scan .next/qa --target qa --allow-map-sources`. Next.js runs three
compilers, for the browser, Node.js and the edge runtime, and each one writes its own
`build-gates.json`. `--allow-map-sources` is for the source maps of edge code, which
stay on the server.

## Rsbuild, Rslib, Rolldown, tsdown and tsup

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

## Jest

```js
// jest.config.js
export default {
  transform: {
    '\\.[jt]sx?$': ['build-gates/jest', { transformer: 'babel-jest' }],
  },
};
```

`BUILD_GATES_TARGET=E3 jest` runs the tests against the code compiled for E3.
Name the transformer you would otherwise list in `transform` as `transformer`,
and its options as `transformerOptions`: Build Gates compiles the modules that
use `env()`, then hands every module to that transformer. `@swc/jest` works the
same way.

`ts-jest` works too, with `isolatedModules: true` in the `tsconfig.json` it uses.
Without that, its type checker can read a test file from disk instead of the code
Build Gates compiled, and the test fails with `Cannot find module
'build-gates/compile-time'`. Check types with `tsc --noEmit` instead. In a file
that uses `env()`, a stack trace through `ts-jest` has the right line, but its
column can be off.

## Vue, Svelte, Astro and MDX files

With Vite and Vitest, use `env()` in a `.vue` or `.svelte` file as in any other module,
**in the script and in the template**. The plugin needs no option:

```vue
<!-- src/App.vue -->
<script setup>
import { env } from 'build-gates/compile-time';
import NewPanel from './NewPanel.vue';
import OldPanel from './OldPanel.vue';
</script>

<template>
  <NewPanel v-if="env('qa')" />
  <OldPanel v-else />
</template>
```

```svelte
<!-- src/App.svelte -->
<script>
import { env } from 'build-gates/compile-time';
import NewPanel from './NewPanel.svelte';
import OldPanel from './OldPanel.svelte';
</script>

{#if env('qa')}
  <NewPanel />
{:else}
  <OldPanel />
{/if}
```

A `qa` build ships only `NewPanel`. The same goes for markup in the template, for
`{{ env('qa') ? 'a' : 'b' }}`, and for a boolean that the component's own script declares.

**Two forms in Vue show the right thing but ship both sides:**

- **`v-show`.** Vue keeps the element and hides it. Use `v-if`.
- **A boolean imported from another module,** such as `export const isQa = env('qa')`, in
  a template. Vue reads it when the page runs. Call `env()` in the component, or choose
  the component in the other module: `export const Panel = env('qa') ? NewPanel : OldPanel`.

Some limits:

- Text that looks like a call, such as `<p>env('qa')</p>`, is an error in a component that
  imports `env`. Show it from a string: `{{ "env('qa')" }}`.
- The component must import `env` itself, once, in a `<script>` block, not in a file that
  `src` names.
- Templates in another language, such as Pug, can't use `env()`. The script can.
- A template can't declare a name that the script imports it as, as in
  `v-for="env in list"`. The build fails and shows where.
- A Svelte **library** build isn't minified, so it can keep the other side's text. The app
  that bundles the library removes it.
- The ESLint plugin doesn't check these files. `build-gates validate` does.

**With other bundlers, and in `.astro` and `.mdx` files,** a build with `env()` in a
component fails. Put the gated code in a `.js` or `.ts` module that the component imports.
`validate` and `doctor` report `.astro` and `.mdx` files, but can't tell which bundler
compiles a `.vue` or `.svelte` file.

## TypeScript

`build-gates/compile-time` ships its own types. Use `moduleResolution`
`bundler`, `node16`, or `nodenext` so TypeScript can resolve it. TypeScript 6
and 7 are tested.

`build-gates doctor` checks the resolution with your project's TypeScript. On
TypeScript 7, which has no JavaScript API, it runs your `tsc` instead. If a
source already imports `build-gates/compile-time`, the check is as strong as
on TypeScript 6. If not, doctor can only read `moduleResolution` from the
config, and says so.

### Check names while you type

The build rejects a name that isn't in the config. To have TypeScript reject it
too, and complete the names in your editor, register the config in a `.ts` file
that your `tsconfig.json` includes, such as `src/build-gates.ts`:

```ts
import type config from '../build-gates.config.js';

declare module 'build-gates/compile-time' {
  interface Register { config: typeof config }
}
```

`env('E33')` is then a type error. Environments and groups are both accepted.
Nothing needs to import the file, and it adds nothing to the build.

- The config must use `defineConfig`, which keeps the names. Without it, `env()`
  still takes any string.
- TypeScript reads a JavaScript config only with `allowJs`. Without it the import
  fails with `TS7016`. If you can't turn it on, because `tsc` writes your output
  and would write the config too, or because the config is in `package.json`,
  list the names instead, and keep them the same as the config's. The build
  still checks each name against the config itself:

  ```ts
  export {};

  declare module 'build-gates/compile-time' {
    interface Register { config: { environments: ['E2', 'E3'] } }
  }
  ```

- A TypeScript program has one set of names. When one program covers several
  apps, or a library that they compile, give each config a property
  (`interface Register { shop: typeof shop; admin: typeof admin }`). `env()` then
  accepts the names of all of them, and each app's build rejects those that
  aren't its own.

## The CLI

The `build-gates` command ships with the package.

| Command | What it does |
| --- | --- |
| `build-gates init` | Writes the config and prints what to add for each tool. See [above](#start-with-init). |
| `build-gates validate --all-targets src` | Compiles every module under `src` that uses `env()`, for every environment, without building. Finds errors in files no entry reaches yet. |
| `build-gates list src` | Shows each `env()` call and the environments where it is true, and counts those that are true everywhere. `--target E3` shows what E3 turns on. `--name E3` shows the calls that name E3. |
| `build-gates retire staging src` | Takes a finished environment or group out of the code. See [below](#retire-a-gate). |
| `build-gates test --all-targets -- npm test` | Runs a command once per target, with the target set, and reports each result. |
| `build-gates doctor` | Checks the config, target, installed tool versions, plugin setup, TypeScript resolution, sources, Nx or Turborepo cache inputs, and workspace libraries built with a plugin. |
| `build-gates report --verify dist/build-gates.json --target E3` | Checks that a build's manifest matches the config and was built for E3. |
| `build-gates scan dist` | Checks built output before you publish it: fails on a leftover `build-gates/compile-time` import, on source maps that embed modules that use it, and on output compiled for more than one target. |
| `build-gates scan dist --target E3` | Also checks that every Build Gates stamp in the output is E3's under the config. |

`test` starts the command directly, without a shell, so `&&`, `*` and `$VAR` in it are
passed on as they are. On Windows, where npm and the commands of packages are `.cmd`
files, it finds and starts them too.

[Build Gates in CI](ci.md) has a workflow, the exit codes, and the JSON and GitHub
annotation output (`--format`).

`scan` needs no config or target, and reads only the output, so it works
whichever tool built it. It checks `.js`, `.mjs`, `.cjs`, `.html`, and `.map`
files, and inline source maps, skipping `node_modules` and dot directories. A
build with Build Gates never emits the specifier, so `scan` reports every
occurrence, including one in a comment or string. A source map with sources
fails because it publishes the code the build removed (see
[source maps](semantics.md#source-maps-contain-removed-code)); pass
`--allow-map-sources` if you keep your maps private.

`scan` also reads the stamps builds record: in each `build-gates.json` under
the paths, dot directories and `node_modules` included, and in stamp
comments that survived in the files it checks, inline scripts in HTML included. It fails when it finds more
than one, a file for another target that a build left beside its manifest
included, as in a deploy directory that combines a Module Federation host
and a remote, or an app and a library, built for different targets. With
`--target`, which reads the config, every stamp must be that target's. A
stamp-shaped string is not a stamp. Output without a manifest whose comments
were minified away has no stamp for `scan` to read.

Whether gated code itself is gone depends on the bundler and on how the code
is written (see [how gated code is written](semantics.md#how-gated-code-is-written)).
To check it, put text that only one target's code contains into that code,
and forbid it in every other target's output:

```sh
BUILD_GATES_TARGET=E2 npm run build
npx build-gates scan dist --forbid 'new checkout'
```

Each `--forbid` fails on that exact text, with its line and column, and in
the sources a source map embeds. It reads every file under the paths,
whatever its type, so it finds text in a message catalog, a stylesheet, an
SVG, or an RSC payload that a gated feature adds. That includes dot
directories such as `.next` and `node_modules` directories inside the output,
such as a server bundle's, but not `.git`, and it does not follow symbolic
links. It decompresses `.gz`, `.br` and `.zst` files, and fails on one it cannot
decompress. In a binary file it reports the byte offset.

### Retire a gate

When an environment is gone, or a feature has shipped everywhere, `retire` takes its name
out of the code. It prints the change, and makes it when you add `--write`:

```sh
npx build-gates retire staging src                   # the environment is gone
npx build-gates retire new-search src --as true      # the group's code now ships everywhere
```

```diff
-  if (env('staging')) {
-    showBanner();
-  } else {
-    track();
-  }
+  track();
```

- `--as false`, the default for an environment, removes the gated code. `--as true` keeps it
  for every environment. A group needs one of the two.
- A call that names others too keeps them: `env('staging', 'qa')` becomes `env('qa')`.
- It simplifies `if`, `? :`, `&&`, `||` and `!` where the result is sure to do the same,
  and removes the import when nothing uses it. Everywhere else, such as
  `const on = env('staging')` or a Vue template's `v-if`, it writes `true` or `false` and
  **lists the place for you to look at**.
- It doesn't remove imports and variables that nothing uses any more. Run your linter,
  formatter and tests after it.
- Run it before you change the config, because every module has to compile. Then take the
  name out of the config, and update CI and hosting that set the target.

## Recording the target in the output

Every plugin writes `build-gates.json` into the output directory, unless you
pass `manifest: false`. Pass a file name or `{ fileName }` to name it
otherwise; only `build-gates.json` is read by other builds. With esbuild, a
build without `outdir` or `outfile` skips the manifest unless you asked for
it. The manifest names the target, the environments, the groups if the config has
any, a digest of the config, the config's path relative to the build's working
directory, and the Build Gates compiler version, plus a source revision if you pass one
(`manifest: { sourceRevision }`). When another source named a different target,
it also records `targetSource`, the source that decided, and `overridden`, each
source it overrode with the target it named. Otherwise neither field appears.
The config's path shows which file the build used. A project without a config
of its own uses the first one in a directory above it, even outside its
repository, and `build-gates doctor` warns about that.
A deployment can check what it received with
`build-gates report --verify dist/build-gates.json --target E3`. Always name the
target you expect: without `--target` or `BUILD_GATES_TARGET`, `--verify`
checks only that the manifest matches the config and that its target is a
configured environment, so it would accept an E2 build in an E3 deployment.

A build that compiled a module also records its `stamp`, a digest of the
target and the config, and the `outputs` that hold its code, whatever their names. Each compiled module
ends with the same stamp in a comment, `/*! build-gates bg1:… */`. A build
that bundles one of those outputs, or a module with that comment, compares
the stamp with its own and fails with `BG302` if they differ
([ADR 0016](../adr/0016-compiled-output-provenance.md)). With
`manifest: false`, a build writes neither, but still checks what it bundles.

Builds that write to the same directory for the same target and config, such
as one per library format, share the manifest: each keeps the outputs the
others recorded, as long as the files exist. A build for another target or
config names itself in the manifest and moves the files that an earlier build
left there to `others`, with the target of each. Bundling one still fails with
`BG302`, and `scan` and `report --verify` fail while such a file is there. Clean
the directory first, or use one directory per target.
Builds that run at the same time in separate processes can replace each
other's record; give those a directory each. A tool that runs esbuild with
`write: false` writes the manifest itself, and may write one per format to the
same path at once, as tsup does. The plugin rewrites it when the process exits
normally, so a watch session, or a script that bundles the library in the same
process, can see an incomplete one before that.

The manifest contains no timestamps, so the same build into a clean directory
produces the same file.

## ESLint (optional)

`build-gates/eslint` reports the same problems in your editor, and gates that
can never be true. See [the ESLint plugin](eslint.md).

Next: [what Build Gates does to your code](semantics.md),
[errors](errors.md), and [what Build Gates guarantees](guarantees.md).
