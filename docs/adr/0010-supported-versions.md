# ADR 0010 — Supported versions

**Status:** Accepted; Rspack added by [ADR 0014](0014-rspack.md); Rollup 5 added (#101), see [Rollup 5](#rollup-5). Proven by the CI `test` matrix, which runs `npm test`
on each Node version below with the newest hosts, and on Node 22.18.0 and
26.15.1 with the oldest hosts. Node 26 added, see [Node 26](#node-26).

## Context

The beta criteria require the supported toolchain matrix to reflect tested
evidence, not desired support. Until now every check ran on Node 24.23.0
with one pinned version of each host, and `engines` and the peer ranges
named only those versions.

## Decision

**Node.** `engines` is `^22.18.0 || ^24.11.0 || ^26.13.0` in every
package. CI tests 22.18.0, 22.23.5, 24.11.0, 24.23.0, 26.13.0, and 26.15.1. The
floors for Node 22 and 24 are those of the
compiler's runtime dependencies: `@babel/parser` and `@babel/traverse` 8
declare `^22.18.0 || >=24.11.0`. (Config modules also load synchronously with
`require()` of ES modules, which Node runs without a flag from 22.12.0.) Each
job uses the npm that ships with its Node: 10.9.3, 10.9.9, 11.6.1, 11.21.3,
11.20.0, and 11.21.3. Every consumer the checks install uses `--engine-strict`, so a
package, `build-gates` or any dependency, that does not declare support for
the Node in use fails the check rather than printing a warning.

**Hosts.** Each host's peer range starts at the oldest version the checks
pass with, and ends at its next major:

| Host | Peer range | Oldest tested | Newest tested | Why the floor |
| --- | --- | --- | --- | --- |
| Webpack | `^5.101.0` | 5.101.0 | 5.113.0 | webpack-cli 7, which the checks drive there, requires it; webpack-cli 8 needs 5.112.0. |
| webpack-cli | (not a peer) | 7.0.0 | 7.3.1 | First release of the major. |
| Rspack (`@rspack/core`) | `^2.2.0` | 2.2.0 | 2.3.7 | Earlier 2.x releases recompile modules that use Build Gates on every warm build (ADR 0014). |
| @rspack/cli | (not a peer) | 2.2.0 | 2.3.7 | Matches `@rspack/core`. |
| Rollup | `^4.0.0 \|\| ^5.0.0` | 4.0.0 | 4.70.0; 5.0.4 in its own check | First release of the major. |
| @rollup/plugin-node-resolve | (not a peer) | 16.0.0 | 16.0.3 | First release of the major. |
| Vite | `^7.0.0 \|\| ^8.0.0` | 7.0.0; 8.0.0 | 7.3.8; 8.4.1 | First release of the previous major, see [Previous majors](#previous-majors). |
| Vitest | `^5.1.2` | 5.1.2 | 5.1.2 | npm 10.9, the npm of Node 22, crashes installing any earlier Vitest 5 release. |
| esbuild | `^0.25.0 \|\| ^0.26.0 \|\| ^0.27.0 \|\| ^0.28.0` | 0.25.0; 0.28.0 | 0.25.12, 0.26.0, 0.27.7; 0.28.2 | Each minor is a breaking release for esbuild. 0.25 is the line Vite 7.0 uses, see [Previous majors](#previous-majors). |
| Jest | `^29.0.0 \|\| ^30.2.0` | 29.0.0; 30.2.0 | 29.7.0; 30.5.2 | First release of the previous major. In Jest 30, babel-jest supports Babel 8, which the Jest profiles use, from 30.2.0. |
| ESLint | `^9.0.0 \|\| ^10.0.0` | 9.0.0 | 10.16.0 | First release of the major, where flat config became the default (ADR 0012). |

The newest set is the root `devDependencies` and lockfile. The oldest set is
`fixtures/consumer/hosts.json`, installed with
`node scripts/install-hosts.mjs oldest`. `BUILD_GATES_HOSTS` selects the set:
the consumer checks install the same versions, and `npm test` first checks
that the workspace and each consumer resolve every host at the selected
version, so a run cannot be labeled with versions it did not use.

The oldest set is installed with `--legacy-peer-deps`: each host's floor is
tested on its own, but they share one workspace, where Vite 8.0.0's optional
peer `esbuild ^0.27.0` conflicts with esbuild 0.28.0. ESLint is not
installed into the workspace, which never runs it: in that install, ESLint
9.0.0 hoists `ajv` 6, which Webpack 5.101.0's `ajv-keywords` then resolves in
place of `ajv` 8. The ESLint check installs the selected ESLint in its own
consumer and asserts its version.

**Vitest** runs the Vite plugin, and is an optional peer so that its tested
range is declared, and checked by `build-gates doctor`. npm 10.9.0 and 10.9.9,
the npm of Node 22 releases, crash with `Cannot read properties of null (reading
'edgesOut')` installing Vitest 5.0.0 through 5.1.1, with or without
`build-gates`. Vitest 5.1.2 installs, so it is the floor: older releases may
work for projects on npm 11, but are not tested.

### Node 26

The Node 26 floor is 26.13.0, its first LTS release, as 24.11.0 is Node 24's.
Babel 8 would allow any 26.x, but the releases before LTS were superseded and
are not tested. The oldest hosts moved from Node 24.23.0 to 26.15.1, the newest
Node. No adapter, compiler, or CLI code changed. A new Node line is added once
it is LTS and passes the matrix, so odd-numbered and pre-LTS releases stay
outside `engines`. `.nvmrc`, which the browser checks and the release workflow
use, stays on Node 24.

### Previous majors

Issue #153: a week's npm downloads on 2026-12-30 had 17% of Vite on 7 and 43% of
Jest on 29, and npm refuses to install next to a host outside the peer range. The
maintainer decided to support both for 1.0. `npm run test:previous` runs the
Vite, Vitest, contract and Jest checks with them on every job, at the previous
major's newest release with the newest hosts and its first with the oldest, so
no CI job was added. Four run at a time. Jest 29 uses Babel 7, in the
check's own package.json. Dependabot updates that file within each major.

esbuild 0.25 to 0.27 were added the same way, on the maintainer's decision: 0.25
and 0.27 had 33% of its downloads that week. The last release of each line runs
with the newest hosts, and 0.25.0 with the oldest. Their versions are in
`hosts.json`, as those lines should get no more releases.

Not added: Vite 6, two majors behind, unless someone asks. Rspack 1 recompiles
gated modules on every warm build (ADR 0014). ESLint 8 is out of support. Vitest
4 has no `defineCacheKeyGenerator`, which keeps modules cached for one target
out of another's run.

### Rollup 5

Rollup 5 declares `engines.node` `>=22.22.0`, above the Node 22 floor, and
every check installs with `--engine-strict`. The newest host set is installed
into the workspace on every Node in the matrix, Node 22.18.0 included, so it
stays on Rollup 4. Rollup 5 is tested like TypeScript 7:
`npm run test:rollup5` runs the Rollup consumer check with the Rollup version in
`fixtures/consumer/rollup5/package.json` installed in the consumer, with the
newest host set, on each Node release that satisfies Rollup 5's `engines`
(all but 22.18.0 in the matrix), and prints that it skipped on
the others. The fixture's `engines.node` is Rollup's own, and the check fails
when the installed Rollup declares another, so a Rollup 5 release that raises
its floor cannot leave a skip that hides a failure. Dependabot proposes Rollup
5 releases for that file and ignores Rollup majors in the workspace.

The peer range is `^4.0.0 || ^5.0.0`, as ESLint's spans two majors. Rollup 5
on Node 22.18.0 to 22.21 is outside Rollup's own support, not Build Gates'.
The contract, optimizer, and browser checks run with Rollup 4; with Rollup
5.0.2 in the workspace on Node 24.23.0, `npm test` passed.

## Alternatives considered

- **Testing every combination.** Rejected as too slow for each pull request.
  The matrix tests each Node line's oldest and newest release with the newest
  hosts, and the oldest hosts with the oldest and newest Node.
- **Older Webpack 5 releases.** They need webpack-cli 6 or earlier, a second
  CLI profile. Revisit if users need them.
- **Jest 30.0 and 30.1 with Babel 7.** A second Babel profile. Revisit if
  users need them.
- **Rollup 5 as the newest host.** It would raise the Node floor to 22.22.0,
  a breaking change, or need a newest set per Node release.
- **Node 20.** Out of support upstream, and it would need an asynchronous
  config loader.
- **Node 22.12 to 22.17.** The checks passed there with npm's default,
  warning-only engine check, but Babel 8 does not declare support for them,
  so projects with `engine-strict` could not install `build-gates`. Babel 7
  would lower the floor at the cost of a second parser version.

## Consequences

- A new host or Node release is supported once it is added to the matrix and
  passes, not when it is published. Raising a floor is a breaking change.
  Dependabot proposes each new host release as a bump of the newest set
  (issue #31); the table above records the versions as of this decision, and
  the compatibility record has the current ones.
- Host versions between the oldest and newest are assumed to work. A
  regression in between would surface only when reported or tested.
- Keep the CI matrix, `engines`, `hosts.json`, and the peer ranges in step.

See the [compatibility record](../compatibility.md#supported-versions).
