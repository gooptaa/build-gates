# ADR 0016 — Detecting output compiled for another target

**Status:** Accepted (issue #61); the maintainer settled the open questions
on 2026-12-16, below. Implemented, as the implementation notes below
record. Amends
[ADR 0003](0003-compiler-transform.md), [ADR 0008](0008-cli.md), and
[ADR 0009](0009-build-manifest.md).

## Context

A module compiled by Build Gates has no `env()` call and no compile-time
import left. Its branches are fixed to the target it was built for, and
nothing in it says which one. When such a module is compiled ahead of time,
another build can bundle it unchanged. Examples are an Nx buildable library,
an internal package published already compiled, and a Module Federation
remote. Every check then passes:

- The app build succeeds.
- `report --verify` accepts the app's manifest, which names the app's target.
- `scan` finds no specifier.

The app runs the library's target's code. Only `scan --forbid` catches it,
and only when you already know the text to forbid. The setup guide tells
people to compile libraries in the app. But the unsafe pattern looks like
ordinary monorepo practice, and Principle 8 says to design for the engineer
who reads nothing.

To catch it, compiled output must record what it was compiled for, in a form
that a later build or check can find. The issue suggests a legal comment
(`/*! … */`) in each compiled module. Legal comments are meant to survive
minification, so we checked whether they do.

### Evidence: what survives a production build

The probe used a library module with a `"build-gates:…"` directive at the
top, `/*! build-gates:c1 */` before its export, and `/*! build-gates:c2 */` at
its end. An entry imports it, and each host builds the entry with default
production options unless the row says otherwise. Run on Node 24.23.0 with
esbuild 0.28.2, Rollup 4.70.2, terser 5.51.4, Vite 8.4.2, Webpack 5.113.0, and
Rspack 2.3.7:

| Build | Leading comment | Trailing comment |
| --- | --- | --- |
| esbuild, `minify: true` | kept | kept |
| esbuild, `minify: true`, `legalComments: 'none'` | dropped | dropped |
| Rollup, no minifier | kept | kept |
| Rollup with terser defaults in `renderChunk` | kept | kept |
| Vite, default build | dropped | dropped |
| Vite, `minify: false` | kept | kept |
| Vite library mode, default | dropped | dropped |
| Webpack, `mode: 'production'` | dropped | dropped |
| Webpack, `concatenateModules: false` | dropped | moved to `main.js.LICENSE.txt` |
| Webpack, `minimize: false` | kept | kept |
| Rspack, `mode: 'production'` | dropped | dropped |
| Rspack, `minimize: false` | kept | kept |

Every bundler dropped the directive, and Rollup warns about it. With
minification on, a comment attached to code the minifier inlines or removes
goes with that code. Webpack's comment extraction, where it applies, moves
the comment out of the module into a separate file.

So no in-code stamp survives every common library build. An in-code stamp
can only be a second line of defense. The primary record has to sit beside
the output, not inside it.

## Decision

**1. A stamp.** The stamp is `sha256(target, configDigest)`, truncated to 16
hex characters and prefixed with a scheme version: `bg1:3f9a…`. It names the
pair a module was compiled for without printing the target. A target name
can identify a customer or a government environment, and an in-code stamp
would ship in public bundles. The config digest is part of the stamp because
a group's membership changes what a module compiles to under the same target
name ([ADR 0013](0013-environment-groups.md)). A pair is either equal or not.
The stamp doesn't need to be reversible, because the error names the build's
own target, and the library's manifest names the library's.

**2. The primary record is the manifest.** A build that compiled at least
one module writes the stamp in its manifest, as a new `stamp` field. A
consuming build looks for a `build-gates.json` beside each module it
bundles. It searches the module's directory and its parents, up to the
nearest `package.json` with a `name`, and caches the answer per directory.
A `package.json` without one, such as the `{ "type": "module" }` that marks
`dist/esm`, belongs to the package above it, whose manifest may list the
module (#130). If it finds a manifest whose stamp differs from its
own, the build fails with a new `BG302`. The error names the module, the
manifest's path, the manifest's target, and the build's target. The issue's
repro already writes the library's manifest (`manifest: true`), so this alone
catches it.

Each host's adapter needs a hook that sees every module, including
`node_modules` modules its compile step excludes:

- Webpack and Rspack: `finishModules`.
- Rollup and Vite: `moduleParsed`.
- esbuild: the `metafile` inputs in `onEnd`, which the plugin already turns
  on for manifests. esbuild has written its outputs by then, so a mismatch
  fails the build with those outputs on disk, as a manifest name collision
  already does.
- Jest and Vitest: the transform, which sees only the modules the project
  transforms.

**3. A secondary in-code stamp.** The compiler appends
`/*! build-gates bg1:… */` to each module it compiles, after the last
statement. A comment appended after the last statement doesn't shift the
module's source map. The consuming build checks the original source of each
module it bundles, before its own minifier runs. This catches the builds the
evidence table shows keeping the comment, such as unminified libraries and
esbuild and Rollup builds, when the library's manifest is not published.

**4. `scan`.** Without a config, `scan` fails when its paths contain more
than one distinct stamp, in comments or in `build-gates.json` files. That
catches a deploy directory that mixes a host and its remotes, or an app and a
library, built for different targets. With `--target`, which needs the
config, every stamp must equal the build's own.

**5. Unchanged:** compiling libraries in the app stays the documented
pattern. A module with `env()` calls has no stamp, and the app compiles it
for its own target.

## Decisions on the open questions

1. **The manifest is on by default** from 0.1.0. Every adapter writes
   `build-gates.json` unless the build passes `manifest: false`. Item 2 then
   protects libraries whose builds never asked for a manifest. This reverses
   ADR 0009's default; that ADR is amended when this is implemented.
2. **Strict.** A stamp that differs fails the build, whether the target or
   the config differs. That includes the same environments listed in another
   order, which changes the config digest. When the stamp comes from a
   manifest, which records the target and the digest in clear, the error says
   which one differs. When it comes from an in-code comment, which holds only
   the hash, the error says that the target or the config differs, and names
   the build's own.
3. **The in-code stamp is written only when the build writes a manifest.**
   With the manifest on by default, that is every build that doesn't pass
   `manifest: false`, and such a build adds no comments either.
4. **`doctor` warns** when a workspace package's own build uses a Build Gates
   plugin. That is the unsafe pattern, and the warning links to "compile
   libraries in the app" in the setup guide. It is a heuristic, so it stays in
   `doctor` and never fails a build (Principle 4).

## Implementation notes

- **A manifest names its outputs.** A manifest records `outputs`, the
  build's code outputs relative to it, and a later build checks a module
  against the nearest `build-gates.json` only when that manifest lists the
  module. Without the list, a project whose output directory is its own root
  would find its last build's manifest above every source file, and fail when
  the target changes. Only the default name, `build-gates.json`, is read.
  The outputs come from the host, not file extensions: Webpack's and
  Rspack's chunk files, Rollup's and Vite's chunks, and esbuild's outputs
  with exports, without their source maps.
- **Which modules a build compiled.** A manifest has a stamp only when the
  build compiled a module, or bundled one that another build compiled for the
  same target and config, so the record survives a rebundle even when a
  minifier dropped the library's comments. That a build compiled a module is
  recorded apart from the comment, which a later loader or plugin may remove
  (`ts-loader` with `removeComments`, Babel with `comments: false`): Webpack
  and Rspack in the module's `buildInfo`, which their persistent caches keep,
  and Rollup and Vite in the module's `meta`.
- **Only comments.** The comment's text in a string, a template, or a JSON
  module is not a stamp. A module with the text is parsed to find its
  comments; code no parser variant reads counts the text only on a line of
  its own, as the compiler writes it. Rollup, Vite, Webpack, and Rspack see that from
  the stamp comment in the code their module hook reads, which also covers
  modules a cache restored; esbuild counts its own `onLoad` results.
- **The hooks.** Webpack and Rspack check in `finishModules`, with each
  module's source after its loaders; Rollup and Vite in `moduleParsed`;
  esbuild reads each file in its metafile's inputs in `onEnd`
  ([ADR 0015](0015-host-behavior.md)). The manifest is checked first, so the
  error can say which of the target and the config differs.
- **A library compiled again (#133).** Webpack and Rspack treat a package in
  `node_modules` as unchanged while its version is. After its library was
  compiled again for the build's target, a cache or a watch session could
  restore the module of the old target beside a manifest that now names this
  one, and the build passed. The plugin adds a second pre-loader, for modules
  a manifest lists, that records the manifest's stamp when the module is read.
  A restored module whose recorded stamp is another one fails with `BG302`,
  which says to delete the cache. One read before the library had a manifest
  is compared with the file on disk, when no loader changes it. Rejected:
  turning off the hosts' managed paths, which would slow every build, and
  deleting the cache, which is the project's.
- **Not checked.** A dependency the host leaves external, as a Vite SSR
  build does with `node_modules`, is loaded at run time and never seen.
  Vite's dev server, Vitest, and Jest don't bundle, so they don't check.
- **Cache keys.** Whether the manifest is on changes what a module compiles
  to, the stamp comment, so it is part of the Webpack and Rspack cache version
  and the Rollup and Vitest cache keys.

- **Builds that share a manifest (#129).** A library built once per format
  into one directory wrote its manifest once per format, and the last one
  replaced the others, so their outputs lost their record. A build now keeps
  the `outputs` of a manifest already there when its `stamp` equals the
  build's own, for files that still exist, and removes a name it writes itself
  without compiled code. Outputs of one build, and builds in one
  process such as a Webpack multi-compiler, can all be generated before any is
  written. So each host updates the manifest once its files are on disk
  (`writeBundle` and `afterEmit`), with what other builds in the process have
  written, in one synchronous step: a build that fails records nothing, and
  the last one to finish repairs a manifest that overlapping writes garbled.
  esbuild's `onEnd` runs after its outputs are written, so there the manifest
  is read and written in one step. Two processes that write at the same moment can still replace
  each other's record. Rejected: a content hash for each output, which would
  also notice a file rewritten later by a build without Build Gates. That
  case fails loudly with `BG302`, names the manifest, and existed before.
- **Builds for two targets in one directory (#164).** A build used to replace
  a manifest with another stamp, so the files the earlier build left there lost
  their record, and an app could bundle one for the wrong target. The manifest
  still names the target of the build that wrote it last, and now has `others`:
  for each other stamp, its `target`, `configDigest`, `stamp`, and the `outputs`
  that still exist and that no later build wrote. `BG302` and `scan` read it,
  and `report --verify` fails on it. The field appears only when there are such
  files, and `schemaVersion` stays 1: an older reader ignores it, as it had no
  record of those files before. Rejected: only a warning, which leaves the next
  build passing, and failing the build, which would break projects that build
  each target into one directory with hashed names.
- **Two targets, one file name, at the same time.** Builds for two targets that
  write the same name while they overlap finish in any order, so nothing tells
  which one is on disk, except its contents when a caller wrote what esbuild
  gave it. Otherwise the manifest lists the file for both, and a build for
  either target that bundles it fails. One build after the other is not an
  overlap: the later one has the name.
- **Callers that write the files (#165).** With esbuild's `write: false`, the
  caller writes the manifest, and tsup does so for each format at the same time,
  to one path. Each manifest is generated when the caller reads it, with the
  outputs of the builds that finished before. That is not enough: with three
  formats, about one tsup build in ten left a manifest that a shorter one had
  been written over. Nothing tells the plugin when its caller is done, so it
  rewrites such a manifest when the process exits, from the files that changed
  since their build. It never creates one, so a build only for its result, as in
  a test, changes nothing. Until the exit, the file on disk can be incomplete,
  and a process that is killed leaves it so. Rejected: a manifest per build under
  its own name, which every reader of `build-gates.json` would have to find.
- **Stale promises and memory (#179, #180).** A process that stays alive, such as
  a watcher, remembers what it built and what its callers are due to write. When
  something else replaced such a file, an old promise could hide the newer record,
  and a build for the wrong target passed. A promise is now listed beside what is
  recorded, not in place of it, until the contents or the end of the process
  decide, so an undecidable file fails for both targets. Another process's
  manifest is recognised by its file's version too, since it can have the same
  text as one written here. A file that another process replaced without compiled
  code loses its record, unless a caller wrote it here: then it can't be told from
  a file the caller changed, and it keeps failing with `BG302` until a clean build.
  Random sequences of builds by one process found no wrong record. With two live
  processes that keep rewriting the same names, 3 in 15,000 did, so the guide
  still asks for a directory each.
- **Vite workers (#127).** Vite builds a worker with the plugins from
  `worker.plugins` and adds its files to the app's bundle, manifest included,
  where the default file name collided with the app's. A worker's plugin now
  hands its record to the app's, which lists the worker's files in its own
  manifest, or the chunk that embeds an inline worker, and fails with `BG301`
  if the worker was compiled for another target or config, whichever of them
  writes a manifest. When the app's plugin is missing or has `manifest: false`,
  each worker writes a manifest under the same name and Vite keeps the last,
  so with several workers only that one is listed. Put the plugin in `plugins`
  too.

- **`scan` and `doctor`.** `scan` reads the stamps in `build-gates.json`
  files under its paths and in comments in the scripts it checks, comments
  only, and names each file with a stamp that differs. In HTML it reads the
  body of each `script` element, found by a small tokenizer that skips
  comments and the text of text-only elements (`style`, `textarea`,
  `title`, `xmp`, `iframe`, `noembed`, `noframes`), and reads each tag's
  quoted attributes. It is not a full HTML parser: foreign content, such as
  SVG's own `script` and CDATA, and the parser's error recovery are not
  modeled. `--target` takes
  `--config` and not `BUILD_GATES_TARGET`, so a scan without a config needs
  none. `doctor` reads the workspace's packages from npm, Yarn, and Bun
  `workspaces`, `pnpm-workspace.yaml`, and Nx `project.json` files. It warns
  about one whose `*.config.*` file, other than a test, lint, or Build Gates
  config, imports a Build Gates plugin, when another package depends on it
  or its Nx project is a library.

- **A model checks sequences of builds (#167).** `packages/core/test/outputs-model.test.js`
  generates sequences of builds by one or two processes, builds that overlap or
  fail, callers that write a result, change it or don't write it, and other tools.
  It tracks what each file really holds. A file compiled for another target must
  never be accepted. A right file may be rejected only for a reason listed there by
  name, such as two builds that wrote it at once. It found that a build could take
  another process's manifest for its own unfinished one, when their records were
  the same, and so lose that process's files. Such a manifest now adds the files
  that this process lacks, or that changed since it recorded them. With that, 108,000
  sequences had no wrong acceptance, including the kind that 3 in 15,000 had before.

## Alternatives considered

- **The in-code stamp alone,** as issue #61 suggests. Rejected as the primary
  record because of the evidence above. Vite, Webpack, and Rspack production
  builds drop it.
- **A directive** (`"build-gates:…";`). Every bundler drops module-level
  directives, and Rollup warns about them.
- **A runtime expression,** such as an exported constant or a global. That
  changes the module's semantics and can be tree-shaken away. Principle 2
  rules out runtime behavior.
- **Detecting a library built with a Build Gates plugin**, for example from
  Webpack's `output.library` or Vite's `build.lib`. That is a heuristic, it
  misses Rollup and esbuild libraries, and it would reject legitimate
  single-target libraries. At most it is a `doctor` warning (open question
  4).
- **Failing when a package lists `build-gates` as a dependency but none of
  its bundled modules imports the specifier.** It has false positives for
  packages that use Build Gates only in tests or tools.

## Consequences

- When the library's manifest is present, or its comments survive, a build
  that bundles output compiled for another target or config fails, where it
  used to pass every check. That includes Nx buildable libraries and
  internal packages published already compiled.
- When a library publishes neither a manifest nor surviving comments, the
  gap stays open. It is documented as a known limit in
  [what Build Gates guarantees](../guide/guarantees.md).
- Module Federation remotes load at run time, so no build sees them. `scan`
  over the combined deploy directory, and `report --verify` for each remote,
  remain the checks.
- Every adapter gains a module-graph hook. Each one needs packed-consumer
  evidence: a library compiled for E2 that an E3 app bundles fails with
  `BG302`, the same library compiled for E3 passes, and the existing builds
  with the plugin removed still fail. Before any implementation, verify that
  `moduleParsed` gives the code on Vite 8's bundler and that Rspack's
  `finishModules` exposes each module's original source. Either one may need
  an ADR 0015 row.
