# Releasing

How `build-gates` is published to npm ([ADR 0011](adr/0011-release-and-distribution.md)).
Only maintainers with access to the npm package and the repository's `npm`
environment can release.

## Versions and dist-tags

| Version | npm dist-tag | Installed with |
| --- | --- | --- |
| `0.1.0-alpha.N` | `alpha` | `npm install build-gates@alpha` |
| `0.1.0-beta.N` | `beta` | `npm install build-gates@beta` |
| `0.1.0-rc.N` | `rc` | `npm install build-gates@rc` |
| `0.1.0` and later | `latest` | `npm install build-gates` |

A version number can be published only once, ever.

npm gave the first version, `0.1.0-alpha.0`, the `latest` tag, and a package
must keep one. Releasing a prerelease does not move `latest`, so until `0.1.0`
a maintainer moves it to the newest beta after its verify job passes:
`npm dist-tag add build-gates@<version> latest`. `npm view build-gates
dist-tags` shows where each tag points.

Creating the package through npm's staged publishing also left a public
placeholder version, `0.0.0-stage`.

## Releasing a version

1. On a branch from `main`, set the same version in
   `packages/build-gates/package.json` and `packages/core/package.json`, and
   run `npm install` to update the lockfile.
2. In `CHANGELOG.md`, move the `Unreleased` entries under a `## <version>`
   heading.
3. Open a pull request. Once CI passes and it is merged, tag the merge commit
   and push the tag on its own:

   ```sh
   git switch main && git pull
   git tag v0.1.0-alpha.1
   git push origin v0.1.0-alpha.1
   ```

4. The [release workflow](../.github/workflows/release.yml) checks the tag
   against the versions and the changelog, packs the tarball, runs the whole CI
   matrix and the dependency audit against it, and stages it under the version's dist-tag with
   provenance. If any step before staging fails, nothing reaches npm: fix it,
   and release with a new version or move the tag.
5. Approve the staged version with two-factor authentication, which
   publishes it: in the **Staged Packages** tab of the package on npmjs.com,
   or with `npm stage list build-gates` and `npm stage approve <stage id>`.
   `npm stage download <stage id>` fetches its tarball first, if you want to
   compare it with the run's `build-gates-tarball` artifact. To discard it
   instead, `npm stage reject <stage id>`; the version number is then used.
6. The workflow's verify job waits up to two hours for the approval, then
   tests the version installed from the registry. If you approve later,
   re-run that job.
7. Check the [npm page](https://www.npmjs.com/package/build-gates): the
   version, its dist-tag, and the provenance badge.

## Testing a release candidate locally

```sh
npm ci
node scripts/pack-package.mjs /tmp/release   # prints the tarball path
BUILD_GATES_PACKAGE=/tmp/release/build-gates-<version>.tgz npm test
BUILD_GATES_PACKAGE=/tmp/release/build-gates-<version>.tgz npm run test:browser
```

After a release, `BUILD_GATES_PACKAGE=build-gates@<version> npm test` tests
the published package, and fails if its tarball differs from the registry's.

## Rolling back

You cannot replace a published version. Instead:

- **Deprecate it**, so installs warn, and publish a fixed version:
  `npm deprecate build-gates@<version> "<reason>; use <fixed version>"`.
- **Move a dist-tag** back to the previous good version, if the bad one is
  what `latest` or a channel installs:
  `npm dist-tag add build-gates@<good version> <tag>`.
- **Unpublish** only for a release that must not be downloaded at all, such
  as one that contains a secret. npm allows it within 72 hours of
  publishing if nothing depends on it, and later only in limited cases; the
  version number still cannot be reused, and unpublishing every version
  blocks publishing for 24 hours. See
  [npm's unpublish policy](https://docs.npmjs.com/policies/unpublish).

Each of these needs two-factor authentication on the maintainer's account.

## First publish and trusted publishing setup

Done once, for `0.1.0-alpha.0`. The first version cannot be published by the
workflow, because npm configures a trusted publisher on a package that
already exists, so the maintainer publishes the tarball the workflow built
and tested:

1. Enable two-factor authentication on the npm account.
2. Tag the release commit and push the tag, as above. The workflow packs and
   tests the tarball, then fails at its publish step, because npm does not
   yet trust it. This is expected.
3. Download the tested tarball from that run and publish it, entering a
   two-factor code when asked:

   ```sh
   gh run download <run id> --name build-gates-tarball --dir /tmp/build-gates-release
   npm publish /tmp/build-gates-release/build-gates-0.1.0-alpha.0.tgz --tag alpha --access public
   ```

4. Re-run the run's failed jobs. The stage step finds the version on the
   registry with the same tarball and skips staging, and the verify step
   tests the published package.
5. On npmjs.com, in the `build-gates` package settings, add a trusted
   publisher: GitHub Actions, repository `gooptaa/build-gates`, workflow
   `release.yml`, environment `npm`. Leave **Allow npm publish** and **Allow
   npm dist-tag** unchecked, so the workflow can only stage versions for your
   approval. A new trusted publisher must publish successfully within two
   days.
6. In the repository settings, add protection rules to the `npm`
   environment, such as a required reviewer, so a pushed tag waits for
   approval before publishing.
7. Release `0.1.0-alpha.1` through the workflow, and approve it. Check that
   it has provenance.
8. In the package's publishing access settings, select "Require two-factor
   authentication and disallow tokens".
