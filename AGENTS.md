# Working on Build Gates

Read [the design seed](docs/design-seed.md), [the architecture](docs/architecture.md),
and [the roadmap](docs/roadmap.md) before implementing. Use `npm ci` and
`npm test` on the Node version in `.nvmrc`. Record changes to integration
evidence in [compatibility](docs/compatibility.md) and decisions in an
[ADR](docs/adr/README.md).

- Keep host integration code in adapters and reuse the compiler and config rules
  across adapters and the CLI. Add workspace packages as their first use lands.
- Keep target selection explicit and validate it before transforming source.
- Make successful transformations remove the compile-time import and resolve
  every supported use. Exercise missing and skipped integration through real
  consumer build commands.
- Treat the declaration-only package export and adapter designs as proposals
  until tested. Stop and revise the approach if a supported profile emits a
  shippable artifact with a residual compile-time import or predicate.
- Use original fixtures and public sources. Record exact commands, versions,
  build outcomes, and artifact checks in the handoff.
- Keep changes scoped to one work package. Update the roadmap when the next
  contributor needs a different starting point.
