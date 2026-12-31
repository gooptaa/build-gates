# Errors

Every Build Gates error fails the build or test run, and its message starts
with a code: `[BG001] Build Gates: no target was supplied.` Compiler errors
carry the file, line, and column of each problem in the module.

## Missing integration

If a build or a test run can't resolve `build-gates/compile-time`, **the Build Gates
plugin isn't running there.** The package isn't broken. Each tool says it in its own
words:

| Tool | The failure |
| --- | --- |
| Webpack | `Module not found: Error: "./compile-time" is not exported under the conditions [...] from package .../build-gates` |
| Rspack | `Package subpath './compile-time' is not defined by "exports" in .../build-gates/package.json` |
| Rollup | `"build-gates/compile-time" is imported by "src/checkout.js", but could not be resolved` |
| Vite, Vitest | `"./compile-time" is not exported under the conditions [...] from package .../build-gates` |
| esbuild | `Could not resolve "build-gates/compile-time"` |
| Jest | `Cannot find module 'build-gates/compile-time' from 'src/checkout.jest.cjs'` |
| Node.js, running the source | `Package subpath './compile-time' is not defined by "exports" in .../build-gates/package.json` |

**Fix:** add the plugin for your tool to the config that this command uses, as
[setup](setup.md) shows. A project often has more than one: a separate config for
tests, for the server build, or for Storybook. If the plugin is there already, check
that the file isn't left out by its `include` and `exclude` options.

- **Rollup** only warns, and writes the bundle anyway, unless you keep
  `onwarn: failOnUnresolvedImport`.
- **Node.js** can't run source that uses `env()`. Run the built output instead.

**Don't make the error go away** by marking the specifier external, aliasing it to a
module of your own, or mocking it in tests. The build would then succeed without Build
Gates. The package has no such module on purpose, so that a build without the plugin
fails instead of shipping the wrong code.

## Config and target: `BG0xx`

| Code | Meaning | Fix |
| --- | --- | --- |
| `BG001` | No target was supplied, or it is empty or not a string. | Pass `--target`, the plugin's `target` option, or `BUILD_GATES_TARGET`. |
| `BG002` | The target is not in `environments`, or is a group. | Check the spelling and case: `e3` is not `E3`. A name with characters outside printable ASCII is also shown escaped, so a look-alike letter is visible. A group is not a target: choose one of its environments. |
| `BG003` | The config is malformed: not an object, an unknown key, missing or empty `environments`, an empty or non-string name, or a duplicate. In `groups`: not an object, a group named like an environment, an empty group, a member that is not an environment or is another group, or a member listed twice. | Correct the config. Unknown keys are rejected so a misspelled key cannot pass silently; a version of Build Gates before groups rejects `groups` this way. |
| `BG004` | No config was found in the working directory or any parent, or an explicit config path does not exist. | Add `build-gates.config.js`, or check the `config` option or `--config`. |
| `BG005` | One directory has more than one config, such as `build-gates.config.js` and a `"build-gates"` key in `package.json`. | Keep one. |
| `BG006` | The config failed to load: a syntax error, an unsupported file type, no default export, or top-level `await`. | Fix the config module. The error includes the cause. If it says that Node is not supported, use a supported version. |
| `BG007` | A warning, not an error: a lower target source named a different target than the one the build used. For example, the plugin's `target` option overrides `BUILD_GATES_TARGET`, or `BUILD_GATES_CLI_TARGET`, which `build-gates test` sets, overrides the option. | Make the sources agree, or remove the one you didn't mean. To build another target inside `build-gates test`, run that build with `env -u BUILD_GATES_CLI_TARGET -u BUILD_GATES_TARGET`. See [the target](setup.md#the-target). |

## Your code: `BG1xx`

| Code | Meaning | Example | Fix |
| --- | --- | --- | --- |
| `BG101` | `env()` has no arguments, an argument that is not a string literal, or the same name twice. | `env(name)`, `env('E' + n)`, `env()`, `env('DEV', ...names)`, `env('QA', 'QA')` | Write each name as a literal, once. To choose at run time, use an ordinary variable instead of `env()`. |
| `BG102` | The name is not in `environments` or `groups`. | `env('E9')`, `env('e3')`, `env('qа')` with a Cyrillic `а`, shown as `"qа" ("q\u0430")` | Correct the name, or add it to the config. |
| `BG103` | `env` or the specifier is used in a way the compiler cannot replace. | `const f = env`, `env?.('E3')`, `export { env }`, `import * as gates from 'build-gates/compile-time'`, `require('build-gates/compile-time')` | Import `env` by name and call it directly. See [the rules](semantics.md#the-rules-for-env). |
| `BG104` | The module could not be parsed, or its extension is not supported. | A syntax error, or the specifier in an `.astro` file | Fix the syntax, or move the code out of a [component file](setup.md#vue-svelte-astro-and-mdx-files). In Vite, Build Gates also compiles `.vue` and `.svelte`. It compiles `.js`, `.jsx`, `.mjs`, `.cjs`, `.ts`, `.tsx`, `.mts`, and `.cts`, including standard and legacy decorators and `assert` import attributes. A module that only mentions the specifier in a comment is not parsed into an error. If the message says the module nests expressions too deeply, split the deepest expression into named parts. |

The compiler reports every problem in a module together, in source order.

## Integration: `BG2xx`, `BG3xx`

| Code | Meaning | Fix |
| --- | --- | --- |
| `BG201` | The compiled output still imports `build-gates/compile-time`. | This is a Build Gates bug. Please report it with the module that caused it. |
| `BG301` | The plugin is set up in a way that cannot work. | See below. |
| `BG302` | The build bundles a module that Build Gates compiled ahead of time for another target or config: a library built on its own, beside a `build-gates.json` that lists it, or with another build's stamp comment. The message names the module, and, from a manifest, its target. | Compile the library in this build: publish or link it with its `env()` calls in place ([compile libraries in the app](setup.md#monorepos-and-task-runner-caches)). Or build the library for this target and config. If the message says that the build restored the module from its cache, the library was compiled again since it was read: delete the build cache, or restart the watch. |

`BG301` covers:

- **Webpack, Rspack:** the Build Gates loader added without the plugin, or the
  plugin added twice. Also a cache the plugin cannot key by target: a cache
  type other than Webpack's `memory` and `filesystem` or Rspack's `memory` and
  `persistent`, or one whose options have an unexpected shape. That would mean
  a host release changed them; disable the cache and report it.
- **Vitest:** a Vitest that lacks `defineCacheKeyGenerator` or
  `watcher.onFileChange`, which the plugin needs to keep cached modules
  per target. Use a [supported version](../compatibility.md#supported-versions).
- **Rollup, Vite, Vitest, esbuild:** the plugin added twice, such as by a
  shared preset and by the app's own config. Keep one, and set the target
  there.
- **Rollup, Vite, Vitest, esbuild:** an installed package uses `env()`, and the
  [`packages` option](libraries.md) doesn't name it. With Webpack and Rspack, the
  bundler's own error says that it can't resolve `build-gates/compile-time`.
- **Rollup, Vite, Vitest, esbuild:** `include` or `exclude` options keep Build
  Gates from compiling a module that uses `env()`. With esbuild, so does
  another plugin that loads the file first.
- **Rollup, Vite, Vitest, esbuild:** `env()` in an `.astro` or `.mdx` file, or outside
  Vite in a `.vue` or `.svelte` file, which Build Gates does not compile. Move it to a `.js` or `.ts`
  module ([component files](setup.md#vue-svelte-astro-and-mdx-files)). Webpack and
  Rspack report the import as [unresolved](#missing-integration) instead.
- **esbuild:** `bundle: false`, or `manifest` without `outdir` or `outfile`.
- **Watch mode:** the target changed between rebuilds, for example because
  `BUILD_GATES_TARGET` changed. Restart the watch.
- **Manifest:** the manifest's file name is also the name of a build output.
- **Vite workers:** the plugins in `plugins` and `worker.plugins` have different
  targets or configs. Give both the same ones.

## Finding errors early

`build-gates validate --all-targets src` compiles every module under `src` that
uses `env()`, for every environment, and reports every error, including in
files no entry imports yet. `build-gates doctor` checks the setup itself: the
config, the target, installed tool versions, plugin setup, and TypeScript
resolution.
