# What Build Gates guarantees, and what it relies on

Build Gates is safe to rely on when you know where its responsibility ends.
This page lists what it guarantees by itself, what it relies on your setup,
your bundler, or your task runner for, and what each check proves. The
[security boundaries](../architecture.md#security-boundaries) give the
principles; this page applies them.

## What Build Gates guarantees

These hold in every [supported setup](../compatibility.md#supported-versions)
with the plugin for your tool installed as [setup](setup.md) shows. Each is
tested through the packed package in a real consumer.

- **Every build has one explicit, configured target.** There is no default:
  a build without a target fails with `BG001`, and an unknown target or a
  group with `BG002`. When two target sources disagree, the build warns with
  `BG007` and names both ([the target](setup.md#the-target)).
- **Every `env()` call is resolved, or the build fails.** The compiler
  replaces each call with `true` or `false` for the build's target, and
  reports every use it cannot replace, such as a computed name or an
  unknown environment ([errors](errors.md)). A module that uses the specifier
  and cannot be parsed fails with `BG104` rather than being passed through.
- **The specifier never survives a successful compile.** The compiler checks
  its own output and fails with `BG201` if `build-gates/compile-time` is still
  imported.
- **A missing plugin fails the build.** `build-gates/compile-time` has no
  runtime module, so a build without the plugin cannot resolve it
  ([missing integration](errors.md#missing-integration)). With Rollup, this
  holds only with `onwarn: failOnUnresolvedImport`.
- **A plugin set up wrong fails, rather than building the wrong target.** A
  plugin added twice, `include` or `exclude` options that skip a module that
  uses `env()`, a target changed under a running watch, and the other cases
  under `BG301` all fail the build.
- **`env()` means the same thing in every host.** All plugins and the CLI use
  the same compiler and the same config and target rules.
- **Each plugin's own cache is keyed by the target and the config.**
  Webpack's filesystem cache, Rspack's persistent cache, Rollup's `cache`,
  Vitest's module cache, and Jest's transform cache never return a module
  compiled for another target or under another config. In watch mode, an edit
  to the config or a file it imports takes effect on the next rebuild.
- **The compiler parses and never runs your source**, makes no network
  requests, and collects no telemetry.

## What Build Gates relies on

Each of these is outside what Build Gates can see. Where a check can help, it
is named; where none can, the risk is stated.

| Responsibility | Why Build Gates can't own it | What helps |
| --- | --- | --- |
| **Task-runner caches.** Nx, Turborepo, and similar runners replay a task's output from their own cache, keyed only by the inputs you declare. | The runner restores the output without running the build, so no Build Gates code runs. | Declare the target, the config, and the files it imports as inputs, and write each target to its own output directory ([task-runner caches](setup.md#monorepos-and-task-runner-caches)). `build-gates doctor` checks the inputs declared in `nx.json`, `project.json`, and `turbo.json`, but not tasks a runner plugin infers. |
| **Data that a framework caches between builds.** Next.js reuses the results of `fetch` and `unstable_cache` from the last build in the same directory. | The data was computed by another environment's code, but it is data: no import, stamp or source map shows where it came from. | Give each environment its own `distDir` ([Next.js](setup.md#nextjs)), and don't restore one environment's cache for another in CI. |
| **Libraries compiled ahead of time.** A library built with Build Gates on its own has no `env()` left: its branches are fixed to the target it was built for. | A bundling build fails with `BG302` when the library's `build-gates.json` is beside its output or its stamp comments survived. A library published without its manifest and minified carries neither, and a dependency the build leaves external is never checked. | Publish or link libraries with their `env()` calls in place, and compile them in each app ([compile libraries in the app](setup.md#monorepos-and-task-runner-caches)). Keep the manifest in a package you publish compiled, and give each target its own output directory. |
| **Removing the disabled code.** Build Gates replaces each call with `true` or `false`; the bundler's minifier removes the branch it disables and the modules nothing else uses. | Whether a branch and its imports disappear depends on the bundler and on how the code is written. | Write gates as [how gated code is written](semantics.md#how-gated-code-is-written) shows, and check each target's output with `build-gates scan --forbid`. |
| **What else you publish.** Source maps embed whole original files, and a build copies assets a removed branch referred to. | Build Gates' own output is only the compiled modules. | Publish maps without their sources ([source maps](semantics.md#source-maps-contain-removed-code)). `build-gates scan` fails on a map that embeds a module that uses `env()`. |
| **Modules no build reaches.** A file no entry imports is never compiled, so its errors are not reported. | The host decides which modules to compile. | `build-gates validate --all-targets src` compiles every module under `src` that uses `env()`. |
| **Leaving the specifier alone.** Marking `build-gates/compile-time` external, aliasing it to a module of your own, or mocking it in tests makes the build succeed without Build Gates. | It is deliberate configuration of the host. | Don't. `build-gates scan` finds the import an external specifier leaves in the scripts it checks; nothing can find an alias. |
| **Checking what a deployment receives.** Each plugin records the target in `build-gates.json`, unless you pass `manifest: false`. | The deployment happens after the build. | Run `build-gates report --verify dist/build-gates.json --target E3`, always naming the target you expect ([recording the target](setup.md#recording-the-target-in-the-output)). |
| **The config itself.** A `.js` config is code the build runs, with the build's privileges, and a project without a config uses the first one above it. | The config is yours to review, like any build script. | Keep one config per app, or name it with the `config` option. The manifest records the config's path, and `build-gates doctor` warns about a config outside the repository. |
| **Authorization.** A target decides what code a build contains, not who may use it. | Code removal is not access control. | Never gate secrets, access control, or server privileges on `env()` alone. |

## What each check proves

| Check | Proves | Does not prove |
| --- | --- | --- |
| A successful build with the plugin | Every reachable module that uses `env()` compiled for the build's target. | That the disabled code is gone from the output, or that a task runner will not restore another target's output. |
| `build-gates validate --all-targets src` | Every module under `src` that uses `env()` compiles for every environment. | Anything about a build: it runs no host. |
| `build-gates test --all-targets -- <command>` | The command passes once per target, with that target set. | That the command builds with Build Gates at all. |
| `build-gates doctor` | The config, target, tool versions, plugin setup, TypeScript resolution, config location, and declared task-runner inputs look right. | That a build is correct. It reads files; it runs neither the build nor the runner. |
| `build-gates report --verify <manifest> --target E3` | The manifest names E3, matches the current config, and records no file beside it for another target. | That the files beside the manifest came from that build, or that libraries compiled elsewhere used E3. |
| `build-gates scan dist` | No `.js`, `.mjs`, `.cjs`, `.html`, `.htm`, or `.map` file, and no inline source map, imports the specifier or embeds a module that uses `env()`. It skips `node_modules` and dot directories, such as `.next`. | Anything about other files, compressed files, or the directories it skips: use `--forbid` for those. That an alias was not used, or that gated code is gone. |
| `build-gates scan dist --target E3` | Every stamp in the output, in a `build-gates.json` or a surviving comment, is E3's under the config; without `--target`, the output holds at most one stamp. | That output with no stamp was built for E3: a build with `manifest: false`, or a library minified without its manifest, records none. |
| `build-gates scan dist --forbid '<text>'` | The text appears nowhere under `dist`, including compressed files and the sources maps embed. | That code without that text is gone. Choose text only the gated code contains. |
| The ESLint plugin | The same problems as the compiler, in your editor, and gates that can never be true. | Anything the build needs: the compiler checks everything again. |

## Known gaps

No issue is open against these guarantees. Open issues are listed here
until they are fixed.
