# Monorepos and task-runner caches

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
