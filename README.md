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

**Project status:** Design and planning. The first milestone verifies the
compile-time import contract in a real consumer build. See the compatibility
record for evidence as integrations are implemented.

- [Architecture](docs/architecture.md) for workspace layout and package boundaries.
- [Design seed](docs/design-seed.md) for requirements and proposed mechanisms.
- [Roadmap](docs/roadmap.md) for the next contribution and release milestones.
- [Compatibility](docs/compatibility.md) for toolchain results and support status.
- [Contributing](CONTRIBUTING.md) for development and review.
