# Roadmap

## Status

`build-gates` is in beta: `0.1.0-beta.N` versions are published with
provenance under the `beta` dist-tag, and the API may change before `1.0.0`, the next
stable release. The [stability policy](guide/stability.md) applies from then on, and
[#162](https://github.com/gooptaa/build-gates/issues/162) tracks what comes before it.
The [changelog](../CHANGELOG.md) lists what each release added, the [ADRs](adr/README.md) record the decisions
behind it, and the [compatibility record](compatibility.md) has the evidence
for every supported host.

What the beta covers:

- The `env()` compile-time API, one explicit target per build, and
  diagnostics for every unsupported use (ADRs [0001](adr/0001-compile-time-entry-point.md)–[0003](adr/0003-compiler-transform.md)).
- Environment groups, which `env()` accepts in place of their environments
  ([ADR 0013](adr/0013-environment-groups.md)).
- Webpack, Rspack, Rollup, Vite, Vitest, esbuild, and Jest integrations, each
  proven with a packed install, with and without the integration
  (ADRs [0004](adr/0004-webpack-adapter.md)–[0007](adr/0007-jest-transformer.md),
  [0014](adr/0014-rspack.md)), and a record of the host behavior each relies
  on ([ADR 0015](adr/0015-host-behavior.md)).
- `env()` inside Vue and Svelte components with Vite ([ADR 0017](adr/0017-vue-and-svelte.md)),
  Next.js with `--webpack`, and Rsbuild, Rslib, Rolldown, tsdown and tsup.
- The `init`, `validate`, `list`, `retire`, `test`, `doctor`, `report`, and `scan` commands
  ([ADR 0008](adr/0008-cli.md)) and the build manifest
  ([ADR 0009](adr/0009-build-manifest.md)).
- An optional ESLint plugin ([ADR 0012](adr/0012-eslint-plugin.md)).
- Oldest and newest hosts on Node 22, 24, and 26 ([ADR 0010](adr/0010-supported-versions.md)),
  plus pnpm, Yarn Plug'n'Play, Bun installs, Webpack and Rspack Module Federation, Nx, Turborepo, and
  TypeScript 7 consumers.
- A release workflow that tests the tarball, stages it for approval with 2FA,
  and verifies it from the registry ([ADR 0011](adr/0011-release-and-distribution.md)).

## Open work

- Moving the workspace to TypeScript 7, once the tools its checks use
  support it ([#38](https://github.com/gooptaa/build-gates/issues/38)).

## Candidates

Not yet planned; each needs an issue, and a design that keeps a missing
integration failing the build:

- `env()` in components with other bundlers, and in Astro and MDX files, and Firefox and WebKit in the browser checks.
- Build-time module substitution, a tree-shaking report, constant folding,
  editor integration, and richer diagnostics for Boolean expressions.
- Removing arbitrary source regions, only with a design that fails loudly
  when the integration is missing.
