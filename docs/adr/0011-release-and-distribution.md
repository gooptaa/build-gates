# ADR 0011 — Release and distribution

**Status:** Accepted. The tarball checks run in CI. Publishing is proven
once `0.1.0-alpha.0` is on the registry and the release workflow has
published a later version with provenance. Amended for issue #156: the first
stable version is `1.0.0`, not `0.1.0`.

## Context

RELEASE-001 and RELEASE-002 require a package name, a version scheme, a
published-tarball test in a fresh consumer, and a publish pipeline with a
changelog, provenance, and a rollback procedure. The design seed asks for
npm trusted publishing rather than long-lived tokens, and for no release
secrets in the repository. The maintainer owns the npm account and the
`@build-gates` scope.

## Decision

**Name.** One package is published: the unscoped `build-gates`, which every
import, doc, example, and the CLI already use. `@build-gates/core` stays
private and is copied into `build-gates` when it is packed (ADR 0004). The
`@build-gates` scope is held for later packages, such as an Rspack adapter or
an ESLint plugin.

**Versions.** `packages/build-gates` and `packages/core` share one version,
which `scripts/build-package.mjs` enforces, so the manifest's
`compilerVersion` is the published version. Versions follow semver below 1.0:
a minor bump may break the API. Releases go through three channels, each an
npm dist-tag:

| Version | Dist-tag | Purpose |
| --- | --- | --- |
| `0.1.0-alpha.N` | `alpha` | Claim the name and prove the publish pipeline. |
| `0.1.0-beta.N` | `beta` | The first public beta (seed section 22): invite trial use. |
| `1.0.0-rc.N` | `rc` | Optional, before `1.0.0`. |
| `1.0.0` | `latest` | What `npm install build-gates` installs. |

`scripts/release-version.mjs` accepts only these shapes and chooses the
dist-tag, so the workflow never tags a prerelease `latest`. npm itself gave
the package's first version, `0.1.0-alpha.0`, the `latest` tag, which cannot
be removed, only moved; it moves to `1.0.0` when that is published.

*Amended for issue #156.* The plan was a stable `0.1.0` first, and `1.0.0` once
the API had settled in use. The maintainer decided on 2026-12-30 to go from the
betas to `1.0.0`: a `0.1.0` would be what `npm install` gives everyone, without a
promise that it stays compatible. `1.0.0` waits for the work in
[#162](https://github.com/gooptaa/build-gates/issues/162) instead.

**What 1.0 promises** is in the [stability policy](../guide/stability.md): semver
covers the exports, `env()`, the config, the CLI's flags and exit codes, the error
codes, the manifest's fields, and the supported versions, but not message text.
The policy is what one maintainer can keep, so older major versions get no
promised fixes.

**The tarball.** `scripts/pack-package.mjs` packs the package as published:
the core copied in, the repository's LICENSE added, and the file list checked
against `files`, so nothing is missing and nothing else, such as tests or
environment files, is included. Packing is reproducible: the same sources give
the same bytes and integrity hash. The package has its own README, with
absolute links, for the npm page. Packing points those links at the version's
tag, since the docs on `main` can describe unreleased behavior (issue #144).

**The package under test.** Every consumer check installs its `build-gates`
through one function. By default it packs the workspace. With
`BUILD_GATES_PACKAGE` set to a tarball path or a registry spec, every check
installs that instead, after checking its file list; for a registry spec, the
check also requires the tarball's integrity to match the registry's. The same
suite therefore tests the workspace, the release candidate, and the published
package (RELEASE-001).

**Publishing.** Pushing a `v*` tag runs `.github/workflows/release.yml`:

1. **Pack** checks that the tag, both package versions, and a `CHANGELOG.md`
   section agree, then packs the tarball once.
2. **Test** runs the CI workflow, the whole Node and host matrix and the
   browser checks, against that tarball.
3. **Stage** stages that tarball with npm trusted publishing (OIDC, no
   token) from the `npm` GitHub environment, with provenance, since the
   repository is public. The job installs nothing. The trusted publisher may
   only stage (`npm stage publish`), not publish or change dist-tags, so a
   version becomes public only when a maintainer approves it with two-factor
   authentication.
4. **Verify** waits up to two hours until the registry serves the same
   integrity hash, then runs `npm test` against the published version.

The stage step is idempotent: a version already on the registry with the
same integrity is left alone and verified, and one with different bytes
fails. The first version, `0.1.0-alpha.0`, uses this: a trusted publisher is
configured on an existing package, so the workflow cannot publish it. The
maintainer publishes the tarball the workflow packed and tested, with
two-factor authentication, and re-runs the workflow, which then verifies it. After a later version is
published by the workflow, the package is set to require two-factor
authentication and disallow tokens. `docs/releasing.md` is the procedure,
including rollback.

## Consequences

- A version number can never be reused, and unpublishing is limited to 72
  hours (or a few cases after that), so a bad release is deprecated and
  followed by a fixed version rather than replaced.
- `.env`, `.env.*`, and `.npmrc` are ignored, so a local token cannot be
  committed by accident.
- The first release has no provenance; later ones do.
- Every release needs a maintainer present to approve it. A compromised
  workflow or repository can stage a version, but cannot publish one.

## Alternatives considered

- **A scoped name, `@build-gates/build-gates`:** longer imports and a rename
  across the docs, for no protection the held scope does not already give.
- **Separate packages per host (`@build-gates/webpack`, ...):** more releases
  to coordinate and version skew between adapters and the compiler, which the
  single package with subpaths avoids ([architecture](../architecture.md)).
- **Starting at `0.0.1`:** caret ranges on `0.0.x` match only that exact
  version, and as the only version it would be `latest`.
- **An npm token in CI:** a long-lived secret, which npm now discourages and
  trusted publishing replaces.
- **Publishing from the workspace with `npm publish -w`:** packs a second
  time in the publish job, so the published bytes would not be the ones the
  matrix tested.
