# ADR 0009 — Build manifest and report

**Status:** Accepted on Node 24.23.0 for the Webpack, Rollup, Vite, and
esbuild adapters in the contract profiles. Implemented in
`packages/core/src/manifest.js`, the adapters, and `build-gates report`.
[ADR 0013](0013-environment-groups.md) adds an optional `groups` field.
Proven by `npm run test:contract`, `test:vite`, `test:esbuild`, and
`test:cli`.

## Context

The beta criteria require release metadata that identifies the selected
target, where enabled (DX-002). Design seed section 15 proposes a manifest
with the target, the environments, a digest of the normalized config, an
optional source revision, and the compiler version, and leaves open whether
production adapters emit it by default.

## Decision

**Manifest.** The core's `createManifest(resolution, { sourceRevision })`
returns:

```json
{
  "tool": "build-gates",
  "schemaVersion": 1,
  "target": "E3",
  "environments": ["E0", "E1", "E2", "E3"],
  "configDigest": "sha256:<digest of the normalized config>",
  "compilerVersion": "<core version>",
  "sourceRevision": "<only when given>"
}
```

*Amended for issue #63.* When a lower target source named a different target,
the manifest adds `targetSource`, the source that decided (`cli`, `option`,
or `env`), and `overridden`, a list of `{ "source", "target" }` for each such
source, after `target`. Without such a source neither appears, so other
manifests are unchanged. A manifest with them differs from what `report`
prints for the same target, since `report` was not overridden.

*Amended for issue #81.* The manifest adds `configFile` after
`configDigest`: the config's path relative to the build's working directory
(the host's root or context, or the CLI's working directory for `report`),
with `/` separators. A relative path gives the same bytes for the same
project on any machine, and a config that discovery found above the project
shows as a `../` path, where the digest alone could not say which file it
was. `report --verify` prints it, but does not compare it: a deployment can
run the check from another directory.

*Amended for issue #61 ([ADR 0016](0016-compiled-output-provenance.md)).* The
manifest is on by default: `manifest: false` turns it off. An esbuild build
without `outdir` or `outfile` skips the default manifest instead of failing;
an explicit option still fails with `BG301`. A build that compiled a module
adds `stamp`, a digest of the target and the config digest, and `outputs`,
its code outputs relative to the manifest's directory, sorted, as the
last fields. `build-gates report` writes neither, so `report` and an adapter
agree on every other field. Webpack and Rspack now emit the manifest at
`PROCESS_ASSETS_STAGE_REPORT`, after the hosts settle output names.

*Amended for issues #127 and #129.* Builds for the same target and config
that write the same manifest file combine their `outputs` instead of
replacing them, and files for another target move to `others` (#164); see
[ADR 0016](0016-compiled-output-provenance.md). The same
bytes for the same inputs therefore holds for a clean output directory.

It is serialized as two-space JSON with a final newline, without timestamps,
so the same inputs give the same bytes. The digest is the same one used in
cache keys (ADR 0002).

**Adapters.** The Webpack, Rollup, Vite, and esbuild adapters take a
`manifest` option, off by default: `true` writes `build-gates.json` into the
output directory, a string names a relative file, and an object takes
`fileName` and `sourceRevision`. A name that is absolute or leaves the output
directory is rejected. The manifest uses the resolution the build compiled
with, and is written only by a build that succeeds. A file name that is
already an output of the build fails it with `BG301` instead of replacing
that output; Rollup would only warn, and esbuild would overwrite it.:

- Rollup and Vite emit it as an asset in `generateBundle`, ordered last,
  because Vite's own `generateBundle` drops assets from builds that do not
  emit them, such as SSR builds. Each output gets one.
- Webpack emits it as an asset at `PROCESS_ASSETS_STAGE_ADDITIONAL`. Webpack
  emits nothing when Build Gates rejected the build.
- esbuild writes it in `onEnd` next to `outdir` or `outfile`, only when the
  build has no errors. With `write: false` it is added to `outputFiles`. A
  build with the option and neither output path fails with `BG301`. The
  plugin turns on `metafile` to see the outputs, and removes it from the
  result unless the build asked for it. esbuild has written its outputs
  before `onEnd`, so a collision fails the build with those outputs on disk,
  but without the manifest.

Jest and Vitest runs produce no artifact, so they have no option.

**CLI.** `build-gates report [--target] [--config] [--source-revision <rev>]
[--output <file>]` prints or writes the same manifest bytes an adapter writes
for the same inputs. `build-gates report --verify <file>` checks a manifest
against the current config, and against the target when one is selected by
`--target` or `BUILD_GATES_TARGET`, for release pipelines. It exits with 1 on
a mismatch.

## Alternatives considered

- **On by default.** Rejected for now: it would add a file to every existing
  build's output. The decision can be revisited before the first release.
- **Logging the target in every build.** Not done; hosts differ in how they
  show plugin output, and the manifest and `report` cover release pipelines.
- **Reading the source revision from Git.** Rejected: it would run Git during
  builds and make output depend on the checkout. Pass it explicitly.
- **A timestamp.** Rejected for reproducible output.

## Consequences

- The manifest is metadata, not an attestation: nothing signs it, and a
  build tool or person can write any file. Use it to label artifacts, not to
  authenticate them.
- In watch mode a failed rebuild leaves the previous manifest, as it leaves
  the previous output.
- `--verify` cannot prove which code an artifact contains; it checks the
  manifest's claims against the current config.
- A host profile without an output directory, such as esbuild writing to
  stdout, cannot use the option.

See the [compatibility record](../compatibility.md#build-manifest) for the
evidence.
