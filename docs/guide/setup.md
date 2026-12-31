# Setting up Build Gates

Build Gates needs three things: a config that lists your environments, the
plugin for your build tool, and a target for each build. The [examples](../../examples)
are complete projects for each tool.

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

## Add the plugin

1. List your environments in [the config](config.md).
2. Add the plugin for each tool that compiles or runs your code, as its page shows:

   | Tool | Page |
   | --- | --- |
   | Vite, Vitest | [Vite and Vitest](vite.md) |
   | Webpack | [Webpack](webpack.md), and [Module Federation](module-federation.md) |
   | Rspack | [Rspack](rspack.md) |
   | Rollup | [Rollup](rollup.md) |
   | esbuild | [esbuild](esbuild.md) |
   | Next.js | [Next.js](nextjs.md) |
   | Rsbuild, Rslib, Rolldown, tsdown, tsup | [Rsbuild and the others](more-bundlers.md) |
   | Jest | [Jest](jest.md) |
   | Nx, Turborepo | [Monorepos and task-runner caches](monorepos.md). **Without this, a cache can return another environment's build.** |
   | ESLint, optional | [The ESLint plugin](eslint.md) |

3. Give each build [a target](#the-target).
4. Check the setup with `npx build-gates doctor`.

`env()` works in `.vue` and `.svelte` files with Vite: see [components](components.md). For
TypeScript, see [types for `env()`](typescript.md).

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
[manifest](manifest.md) records the override too.

## Next

- [What Build Gates does to your code](semantics.md), and what your bundler removes.
- [The command line](cli.md), and [CI](ci.md).
- [Errors](errors.md), and [what Build Gates guarantees](guarantees.md).
