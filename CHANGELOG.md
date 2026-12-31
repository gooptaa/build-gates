# Changelog

Each release of the `build-gates` npm package. Versions below 1.0 may break
the API in a minor release; prereleases (`-alpha`, `-beta`, `-rc`) are
published under their own npm dist-tags. Until `1.0.0`, npm's `latest` tag
is moved by hand to the newest beta, so a plain `npm install build-gates`
installs that.
See [ADR 0011](docs/adr/0011-release-and-distribution.md).

## Unreleased

- The docs are now a [website](https://gooptaa.github.io/build-gates/), with search (#205).
  Each error ends with a link to its entry there (#207).
- Examples for Vue, Svelte and Next.js, and a starter to open in the browser (#208).
- The setup guide is now a short page with [one page for each tool](docs/guide/setup.md)
  (#204), and there are [instructions for coding agents](docs/guide/agents.md) to paste
  into a project (#206).
- New command: `build-gates retire <name>` takes a finished environment or group out of the
  code. It prints the change, and makes it with `--write`. See
  [setup](docs/guide/cli.md#retire-a-gate) (#148).
- ESLint: `build-gates/no-indirect-gate` also reports `env()` as the condition of a `while`
  or `for`. esbuild and Rollup keep the body of a loop that never runs (#201).
- A build script run with `node --watch` failed to load the config with a `TypeError`. It works now.
- When two Webpack or Rspack builds in one process wrote to the same directory at the same
  time, the manifest could lose a file that one of them built. A build for another target
  could then bundle that file without `BG302`, if its stamp comment was removed too.
- When a watcher and another process built for different targets into one directory at the
  same time, the watcher could forget a file it had built. A build for the other target
  could then bundle that file (#167).
- `env()` works inside `.vue` and `.svelte` files with Vite and Vitest: in scripts, in
  template expressions such as `v-if="env('qa')"` and `{#if env('qa')}`, and in a Vue
  style's `v-bind()`. `validate` and `list` read them too. The guide lists the forms that
  still ship both sides: Vue's `v-show`, and a boolean imported into a Vue template. See
  [setup](docs/guide/components.md) (#151).
- Tested and documented: Next.js 16 with `--webpack`, and why each environment needs its
  own `distDir`. Turbopack isn't supported. See [setup](docs/guide/nextjs.md)
  (#152).
- Tested and documented: Rsbuild, Rslib, Rolldown, tsdown and tsup. See
  [setup](docs/guide/more-bundlers.md) (#154).
- ESLint: `build-gates/no-indirect-gate`, off by default, reports an `env()` whose value is
  passed on, such as `export const isProd = env('PROD')`. Bundlers can then keep the other
  environment's code. See [the ESLint plugin](docs/guide/eslint.md#no-indirect-gate) (#168).
- `build-gates list` shows each `env()` call and the environments where it is true, with
  `--target`, `--name` and `--format json` (#148).
- New command: `build-gates init` writes the config and prints the code to add for each
  of your tools. See [setup](docs/guide/setup.md#start-with-init) (#147).
- With Rspack, or Webpack in watch mode, a build that ran while a library's
  `build-gates.json` was missing or half written could keep the library's code for
  another target from the cache. It now fails with `BG302`.
- Build Gates adds about half as much time to a build with most bundlers. It no longer parses a
  module twice, compiles a module without working out scopes when nothing else in it
  is named `env`, and with esbuild compiles only the edited module in a rebuild. See
  [what it costs](docs/guide/performance.md) (#159).
- A file that is written twice within one step of the clock, 16 ms on Windows, is no
  longer taken for unchanged when it keeps its size. A manifest could then name the
  wrong target for it.
- After a build failed, or while one was still writing, the manifest could lose a file
  that another process had built into the same directory for the same target. A later
  build for another target could then bundle that file (#167).
- The errors guide says what each tool prints when the plugin is missing, in the tool's
  exact words, and what to check. See [missing
  integration](docs/guide/errors.md#missing-integration) (#146).
- Windows is supported and tested. Three things failed there (#150): the Vite dev
  server could miss an edit to the Build Gates config and go on serving the code
  compiled for the old one, `build-gates test` could not start `npm` or a package's
  command, and some paths in `--format json` had backslashes. `build-gates` now
  depends on `cross-spawn`.
- The bundler plugins take `packages`, the installed packages to compile, such as
  `packages: ['@acme/ui']`. The `exclude` pattern the guide gave for that did not work
  with pnpm. See [Sharing gated libraries](docs/guide/libraries.md) (#155).
- A watcher whose files are written by its caller, as with tsup, no longer hides
  that something else has since built one of them for another target. An app could
  bundle that file until the watcher ended (#179).
- A file that another process replaced with one without gates no longer fails with
  `BG302` after this process builds again, unless its caller writes the files (#180).
- `validate`, `test`, `doctor`, `scan` and `report --verify` take `--format json`, one
  versioned JSON document on stdout, and `--format github`, annotations on the pull
  request. See [Build Gates in CI](docs/guide/ci.md) (#149).
- **Breaking:** a command that could not check exits with 2, not 1: a missing or
  invalid config, a missing or unknown target, a manifest file that is missing,
  nothing to scan, a file `scan` cannot decompress, a test command that does not
  start, or a Node that cannot load the CLI. 1 now means only that the check found
  a problem (#149).
- esbuild 0.25, 0.26 and 0.27 are supported, as well as 0.28 (#153).
- A build for another target into the same directory no longer drops the record
  of the files an earlier build left there. The manifest lists them under
  `others`, with their target, so bundling one fails with `BG302`. `scan` and
  `report --verify` now fail while such files are there: clean the directory, or
  use one per target (#164).
- With esbuild's `write: false`, as tsup uses it, the manifest lists the outputs
  of every format, not only one. An app for another target could bundle an
  unlisted format when `legalComments: 'none'` removed its stamp (#165).
- `build-gates/jest` works with `transformer: 'ts-jest'`, which failed with "has no
  process or processAsync method". It needs `isolatedModules: true` (#166).
- Vite 7 and Jest 29 are supported. npm refused to install `build-gates` next to
  them. Jest 29 needs Babel 7 with `babel-jest` (#153).
- TypeScript can check and complete the names in `env()`: register your config
  in the new `Register` interface of `build-gates/compile-time`. Without a
  registration, `env()` takes any string, as before (#145).
- `validate` and `doctor` fail on a `.vue`, `.svelte`, `.astro` or `.mdx` file
  that uses `env()`, as a build does. They said that nothing used it. The errors
  now say that Build Gates doesn't compile those files, and what to do (#142).
- On an unsupported Node, the CLI and a config that cannot load say so, and name
  the supported versions, instead of only a missing `node:zlib` export or a
  `require()` error (#143).
- The package's README links to the docs of its own version, not to `main`, and
  lists Rollup 5 as supported (#144).
- Node 26 is supported, from its first LTS release: `engines` is now
  `^22.18.0 || ^24.11.0 || ^26.13.0`. Before, installing on Node 26 warned, or
  failed with `engine-strict` (#140).

## 0.1.0-beta.3

The fourth beta: fixes for builds that could pass with a library compiled for
another target, and for Vite workers, config edits during a build,
`scan --forbid` and `doctor`.

- Rollup and Vite builds use the config as it was when the build started.
  An edit to the config during a build, as in a watch session, failed that
  build with `BG302` for the app's own source. The build now warns that the
  config changed, and a watcher builds again (#128).
- Builds that share an output directory now share its `build-gates.json`. A
  second build for the same target and config, such as a library's CommonJS
  build after its ES module build, keeps the outputs the first one recorded.
  Before, it replaced them, so an app for another target could bundle the
  first format without `BG302`. Vite's library mode writes two formats by
  default (#129).
- With esbuild, `build-gates.json` no longer lists files that the build only
  copied, such as with the `file` loader, as compiled outputs (#129).
- A Vite worker that uses `env()`, with the plugin in `worker.plugins` as well
  as `plugins`, builds with the default options again, and the app's manifest
  lists the workers' files. A worker compiled for another target or config
  than the app fails with `BG301` (#127).
- `scan --forbid` decompresses `.zst` files, and fails on one that is
  truncated or not Zstandard. It searched their compressed bytes and reported
  that they did not contain the text (#132).
- `doctor` reads extglobs such as `+(a|b)`, character classes and nested braces
  in Nx inputs, instead of warning that they don't cover the config. It says it
  cannot tell for an input with `!(…)` (#131).
- With Webpack and Rspack, a library in `node_modules` that was compiled again
  for the build's target no longer ships its old code from the build cache or
  in a watch session. Both hosts reuse a package's modules while its version
  is the same, and the check compared them with the new `build-gates.json`.
  The build fails with `BG302` and says to delete the cache (#133).
- A build finds the `build-gates.json` of a library compiled for another target
  when the bundled file is beside a `package.json` without a name, such as
  `{ "type": "module" }` in `dist/esm`. That file ended the search, and the
  build shipped the library's code without `BG302` (#130).

## 0.1.0-beta.2

The third beta: fixes from a stress test of the beta, detection of libraries
compiled for another target, Rollup 5 support, and tested installs under
Yarn Plug'n'Play and Bun.

- Rollup 5 is supported: the peer range is now `^4.0.0 || ^5.0.0`. Rollup 5
  itself requires Node 22.22.0; on older Node 22 releases, use Rollup 4.
  The Rollup consumer check runs against Rollup 5 on each tested Node
  release that meets that requirement (#101).
- `build-gates scan` fails when the output holds more than one Build Gates
  stamp, as a deploy that mixes builds for different targets does, and with
  `--target`, when any stamp is not that target's. `build-gates doctor` warns
  about a workspace library built with a Build Gates plugin (#61,
  [ADR 0016](docs/adr/0016-compiled-output-provenance.md)).
- A build fails with `BG302` when it bundles a library compiled by Build
  Gates for another target or config, such as an Nx buildable library or a
  package published already compiled. Every plugin now writes
  `build-gates.json` by default, with a stamp of the target and config and
  the build's outputs, and adds the stamp as a comment to each module it
  compiles; pass `manifest: false` to turn both off. A library published
  without its manifest and minified, or left external, is not detected
  (#61, [ADR 0016](docs/adr/0016-compiled-output-provenance.md)).
- Installing with Bun's package manager is tested: a workspace installed by
  `bun install`, in Bun's isolated layout, builds with Webpack and Vite on
  Node, and the CLI runs there. Bun's runtime and bundler are not tested.
- Build Gates works under Yarn Plug'n'Play. An ES module
  `build-gates.config.js` in a package without `"type": "module"` failed
  every Webpack and Vite build with `BG006` or `BG003`, while the CLI
  accepted it. Both now load the config the same way (#78). `doctor` found no
  installed host, because it looked only in `node_modules` (#79). Webpack
  and Vite are tested under Plug'n'Play.
- The Webpack and Rspack plugin gives each target its own persistent cache,
  by appending the target to `cache.name`. Switching targets used to discard
  the whole cache and rebuild every module, including those that don't use
  `env()`. A `cacheLocation` or `storage.location` you set stays one cache,
  correct but rebuilt on each change of target (#69).
- A new guide page, [what Build Gates guarantees](docs/guide/guarantees.md),
  lists what Build Gates guarantees by itself, what it relies on hosts, task
  runners, and users for, and what each check proves.
- A module that writes the specifier with an escape, such as
  `'build\u002dgates/compile-time'`, is compiled by every adapter and
  checked by `validate` and the ESLint rule. Before, they skipped it, and
  the host failed the build (#65).
- A module that only mentions `build-gates/compile-time`, in a comment or a
  string, is left to the host after the parse, without a traversal or a
  source map: a 3.7 MB module took 1 second instead of 8. Aliases of `env`
  are resolved in one traversal, so 1,600 take milliseconds instead of 11
  seconds. Nesting deeper than the parser's call stack fails with a
  `BG104` that names the nesting, not a syntax error (#72).
- Build Gates parses standard decorators with `accessor` in TypeScript,
  decorators in JavaScript, and import attributes in their older `assert`
  form, which the hosts build and Build Gates rejected with `BG104`. A
  module it cannot parse that only mentions the specifier in a comment is now
  left to the host instead of failing the build (#70).
- A TypeScript type-only re-export of the specifier, such as
  `export type { env } from 'build-gates/compile-time'`, no longer fails with
  `BG103`; it is removed like an import. Left in place,
  `export { type env } from` loads the specifier in esbuild and under
  `verbatimModuleSyntax` (#71).
- `BG102`, `BG002` and config errors show a name that is not printable ASCII
  escaped as well, such as `"qа" ("q\u0430")`, so a look-alike letter can be
  told from the configured name (#80).
- Manifests record `configFile`, the config's path relative to the build's
  working directory, and `report --verify` prints it. `build-gates doctor`
  warns when the config it found is outside the project's git repository.
  A project without a config silently used one from a directory above it,
  and nothing recorded which file (#81).
- `scan --forbid` now reads every file under the paths, whatever its type,
  including dot directories and `node_modules` (but not `.git`), and `.gz`
  and `.br` files decompressed. It read only scripts, HTML and source maps,
  so text in a JSON catalog, CSS, SVG, an RSC payload, `.next`, or a server
  bundle's `node_modules` passed. The specifier and source map checks are
  unchanged (#64).
- The Rollup, Vite and esbuild plugins now fail with `BG301` when added to
  the same build more than once, as the Webpack and Rspack plugin does. The
  build used the first plugin's target, and with esbuild a later plugin's
  manifest named its own target, so `report --verify` accepted the wrong
  build (#77).
- Watch sessions and dev servers now rebuild when a local file the config
  imports or requires changes, with the new values. Webpack, Rspack, Rollup,
  esbuild, Vite and Vitest kept compiling with the old ones until restarted.
  The config is loaded afresh in a worker thread, and only when it or a file
  it loaded changed. A config value must be plain data (#67).
- A build now warns with `BG007` when a lower target source names a different
  target than the one it used, in the host's own warning output, and its
  manifest records `targetSource` and `overridden`. A `BUILD_GATES_CLI_TARGET`
  left in a shell, or set by an outer `build-gates test`, silently replaced a
  plugin's `target` option. The warning says how to build another target
  inside `build-gates test` (#63).
- Webpack's and Rspack's persistent caches are keyed by the config's value as
  well as the target. A config whose value changes without an edit, such as
  one that reads an environment variable or a file, restored modules compiled
  under its old value, and `report --verify` accepted the build (#66).
- Through the Webpack Node API, a `filesystem` cache without
  `buildDependencies` now stores. On Webpack 5.111 and later every store
  failed, so each build ran uncached (#68).
- The setup guide's Nx and Turborepo inputs now cover an app that uses the
  workspace root's config. The per-app path they gave named no file there, so
  the runner restored builds compiled under an old config (#62).
- `build-gates doctor` checks, in an Nx or Turborepo workspace, that each
  task with `BUILD_GATES_TARGET` as an input also has the config and every
  local file it imports as inputs. It warns with the input to add, or when no
  task declares the target (#62).
- The setup guide now says:
  - to compile libraries in each app, not on their own, since a library built
    for one target passes every check inside an app built for another (#61);
  - that `BUILD_GATES_CLI_TARGET` outranks the plugin option, including in
    builds nested inside `build-gates test` (#63);
  - which files `scan --forbid` reads (#64).

## 0.1.0-beta.1

The second beta: Rspack 2 support, environment groups, tested Turborepo
guidance, and adapters that fail instead of producing wrong output when a
host changes behavior they rely on.

- A groups example, [examples/groups](examples/groups/README.md): a Webpack
  project whose config has two groups, built for each environment, with a
  check (`npm run test:groups`) that runs it on the oldest and newest hosts.
- Under Vitest, the plugin reports compiled modules after a config change
  through `vitest.watcher.onFileChange`, a documented API, instead of emitting
  events on Vite's watcher, and fails with `BG301` if Vitest lacks it or
  `defineCacheKeyGenerator`. After a config event it checks the config again
  after 1 s as well as 100 ms, since Vite does not document the window in
  which its watcher drops a repeat change
  ([#52](https://github.com/gooptaa/build-gates/issues/52)).
- `BuildGatesPlugin` fails with `BG301` when the Webpack or Rspack cache has
  a type or shape it does not recognize, instead of leaving the cache unkeyed
  by target. It recognizes a Build Gates error under Rspack by the text Build
  Gates writes, not by the prefix Rspack adds, which Rspack does not document
  ([#52](https://github.com/gooptaa/build-gates/issues/52)).
- Rspack 2.2 and later are supported, through `BuildGatesPlugin` from
  `build-gates/webpack` ([ADR 0014](docs/adr/0014-rspack.md),
  [#40](https://github.com/gooptaa/build-gates/issues/40)). Adding it fixed
  two ways the plugin could produce wrong output under Rspack: its persistent
  cache restored modules compiled for another target, and a development build
  with a Build Gates error still wrote output. `build-gates doctor` checks
  `rspack.config.*`, and the Module Federation check runs with Rspack too.
- Environment groups: a config's optional `groups` names lists of
  environments, and `env()` accepts a group name in place of its
  environments, so `groups: { E3: ['E3-A', 'E3-B'] }` makes `env('E3')` true
  in both builds. Groups cannot nest, and a group is not a target. The build
  manifest records them, and the config digest includes them, so caches and
  `report --verify` see a membership change. `defineConfig` flags a member
  that is not an environment as a type error. A config without groups, its
  digest, and its manifest are unchanged; earlier versions reject `groups`.
  ([ADR 0013](docs/adr/0013-environment-groups.md),
  [#24](https://github.com/gooptaa/build-gates/issues/24))
- The Vite dev server and Vitest watch mode no longer keep code compiled for
  an earlier config when the config is saved twice within 50 ms, as
  format-on-save can: Vite's watcher drops the second change, so the plugin
  now checks the config again after each change.
- The Turborepo form of the task-runner cache guidance is now tested, and the
  setup guide says why each target needs its own output directory: a
  Turborepo restore leaves another target's files in a shared one. It also
  notes that a target in `passThroughEnv`, or `--env-mode=loose`, lets
  Turborepo restore an E2 build for an E3 run.
- `build-gates doctor` no longer crashes in a project with ESLint installed.
  It reports ESLint's version against its full range (`^9.0.0 || ^10.0.0`),
  and the ESLint plugin as optional.
- `build-gates doctor` no longer crashes in a project with TypeScript 7,
  which has no JavaScript compiler API. It checks the resolution with the
  project's own `tsc`. TypeScript 7 is now tested for consumers.
  ([#38](https://github.com/gooptaa/build-gates/issues/38))

## 0.1.0-beta.0

The first beta: the package is ready for trial use. The API may still change
before 0.1.0.

- `env()` takes several names: `env('DEV', 'QA')` is true in a DEV or a QA
  build, the same as `env('DEV') || env('QA')`. Each name must be a configured
  environment, and naming one twice fails with `BG101`.
  ([#18](https://github.com/gooptaa/build-gates/issues/18))
- `build-gates/eslint`, an optional ESLint 9 and 10 plugin: `valid-gates`
  reports what the compiler would reject, and `no-unreachable-gate` and
  `no-redundant-gate` report `env()` calls that the gates around them make
  always false or always true.
  ([#20](https://github.com/gooptaa/build-gates/issues/20))
- `build-gates scan <paths...>` checks built output before it is published:
  it fails on any `build-gates/compile-time` left in a script or HTML file,
  which a build that marked the specifier external leaves, and on source
  maps, separate or inline, that embed a module that uses it.
  `--allow-map-sources` skips the map check.
  ([#23](https://github.com/gooptaa/build-gates/issues/23))
- CI and the release workflow fail on any known vulnerability in the
  repository's dependencies or in the published package's. The package's own
  dependencies had none.
  ([#27](https://github.com/gooptaa/build-gates/issues/27))
- `build-gates scan --forbid <text>` fails on text that must not ship, such
  as a string only another target's code contains, in scripts, HTML, and the
  sources a source map embeds. The semantics guide now shows, for 23 ways of
  writing gated code, which each supported bundler removes, with rules for
  keeping code out of a target's build.
  ([#28](https://github.com/gooptaa/build-gates/issues/28))
- CI installs the package with pnpm, builds a Webpack Module Federation host
  and remote, and checks the Nx cache guidance. The setup guide now covers
  Module Federation: a shared module that uses `env()` can run another
  target's copy when a host and a remote are built for different targets.
  ([#25](https://github.com/gooptaa/build-gates/issues/25))

## 0.1.0-alpha.1

No changes to the package's code. The first version released through the
release workflow: staged by npm trusted publishing, approved with two-factor
authentication, and published with provenance.

## 0.1.0-alpha.0

The first published version: `npm install --save-dev build-gates@alpha`.

- `env('NAME')` from `build-gates/compile-time`, compiled to `true` or `false`
  for one target per build, with the compile-time import removed. Calls are
  resolved by binding, and every unsupported use fails with a diagnostic.
- Config in `build-gates.config.js`, `.mjs`, `.cjs`, or `package.json`,
  discovered from the working directory, with one explicit target per build
  from the CLI, the adapter option, or `BUILD_GATES_TARGET`.
- Adapters for Webpack 5.101+, Rollup 4, Vite 8 and Vitest 5.1.2+, esbuild
  0.28, and Jest 30.2+, each with source maps, watch and cache invalidation,
  and a failure when the plugin is missing or misconfigured.
- The `build-gates` command: `validate`, `test`, `doctor`, and `report`.
- An optional build manifest, `build-gates.json`, that records the target.
- Node `^22.18.0 || ^24.11.0`.
