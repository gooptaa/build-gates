# ADR 0016 — Detecting output compiled for another target

**Status:** Proposed (issue #61). Nothing is implemented yet. Would amend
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

## Decision (proposed)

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
nearest `package.json` and never above the project root, and caches the
answer per directory. If it finds a manifest whose stamp differs from its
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

## Open questions

1. **Manifest on by default.** The primary record works only when the
   library's build writes a manifest. ADR 0009 kept the manifest off by
   default to avoid adding a file to every build's output, and said to
   revisit that before the first release. The recommendation is on by
   default for 0.1.0, with `manifest: false` to opt out. Without that, item
   2 protects only projects that already enabled the manifest.
2. **Strictness.** The proposal fails on a config-digest mismatch even when
   the target name is the same. That is the safe reading, but it rejects a
   library compiled under its own config, with the same environments listed
   in another order or with other groups. The recommendation is to keep it
   strict, with an error that says whether the target or the config differs.
3. **The in-code stamp's cost.** About 30 bytes for each compiled module in
   unminified output. esbuild keeps legal comments by default, so a minified
   esbuild bundle ends with one per compiled module. The option is to stamp
   only when the build writes a manifest.
4. **A library whose package doesn't publish its manifest and whose minifier
   drops comments.** Nothing can detect it. Should `doctor` warn when a
   workspace package's build uses a Build Gates plugin, a sign of the unsafe
   pattern? That is a heuristic, so it belongs in `doctor`, never in the
   build (Principle 4).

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
