# Build Gates

Build Gates is a compile-time feature flagging tool for JavaScript and TypeScript.
It is designed for applications that ship distinct builds from the same source.
Each invocation selects an explicit target. Build Gates replaces predicates such
as `env('E3')` with Boolean literals and removes the compile-time import so the
optimizer can remove unreachable code. In each supported build or test profile,
missing integration must fail before a broken artifact can ship.

The project is organized around a shared compiler with integrations for build
tools such as Webpack, Rollup, esbuild, Vite, and Rspack, test tooling such as
Jest, and a CLI for target validation and build orchestration. The same target
and predicate must have the same meaning across these entry points.

**Project status:** Foundation prototype. The [RFC-001 fixture](fixtures/consumer/rfc-001/check.mjs)
tests a packed, declaration-only import in real builds and test runs. The shared
core resolves the project config and one explicit target for every host, as
described in [ADR 0002](docs/adr/0002-config-and-target-resolution.md), and
compiles predicates by binding, as described in [ADR 0003](docs/adr/0003-compiler-transform.md). The
compatibility record describes the tested profiles and their limits. Use the
Node version in `.nvmrc`, then run `npm ci` and `npm test` to reproduce it.

- [Architecture](docs/architecture.md) for workspace layout and package boundaries.
- [Design seed](docs/design-seed.md) for requirements and proposed mechanisms.
- [Roadmap](docs/roadmap.md) for the next contribution and release milestones.
- [Compatibility](docs/compatibility.md) for toolchain results and support status.
- [Contributing](CONTRIBUTING.md) for development and review.

Build Gates is licensed under [Apache License 2.0](LICENSE).
