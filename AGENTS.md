# Working on Build Gates

Read [the architecture](docs/architecture.md), including its principles, and
[the roadmap](docs/roadmap.md) before implementing. Use `npm ci` and
`npm test` on the Node version in `.nvmrc`. Record changes to integration
evidence in [compatibility](docs/compatibility.md) and decisions in an
[ADR](docs/adr/README.md).

- Keep host integration code in adapters and reuse the compiler and config rules
  across adapters and the CLI.
- Keep target selection explicit and validate it before transforming source.
- Make successful transformations remove the compile-time import and resolve
  every supported use. Exercise missing and skipped integration through real
  consumer build commands.
- Stop and revise the approach if a supported profile emits a shippable
  artifact with a residual compile-time import or predicate.
- Use original fixtures and public sources. Record exact commands, versions,
  build outcomes, and artifact checks in the handoff.
- Keep changes scoped to one work package. Update the roadmap when the next
  contributor needs a different starting point.

## Milestone delivery

- Start each milestone on a topic branch from current `origin/main`. Push the
  topic branch and open a pull request targeting `main` after local verification.
- Follow the [milestone PR workflow](CONTRIBUTING.md#milestone-pull-requests).
  Request Codex review on the ready PR and verify that the review starts.
  Report CI and review status in the handoff. Leave merging to the maintainer.

## Code Review Rules

- Flag changes that allow an omitted or skipped adapter, a missing target, or
  an unknown target to produce a successful artifact in a supported profile.
- Flag changes that give the same predicate different meanings across hosts,
  including reuse of cached transforms from a different target or config.
- Flag new support claims when the packed consumer evidence omits the
  equivalent build with the adapter removed.
- Flag adapter code that relies on host behavior the host does not document
  unless it adds a row to [ADR 0015](docs/adr/0015-host-behavior.md) and a
  check shown to fail when that behavior changes, or fails with a `BG` error
  at runtime when the behavior is missing.
