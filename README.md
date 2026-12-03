# Build Gates

Build Gates is a proposed conditional-compilation tool for JavaScript and TypeScript.
A build selects one explicit target. Build Gates replaces calls such as
`env('E3')` with Boolean literals and removes the compile-time import, so the
optimizer can remove unreachable code. Forgetting the integration must fail the
build in each supported configuration.

This repository is at the design and planning stage. The first milestone is to
prove that a consuming build fails when the transformer is missing.

- [Design seed](docs/design-seed.md) for requirements, proposed mechanisms, and background.
- [Roadmap](docs/roadmap.md) for the checkpoint and first work package.
- [Compatibility](docs/compatibility.md) for recorded proof and support status.
- [Contributing](CONTRIBUTING.md) for development and review.
