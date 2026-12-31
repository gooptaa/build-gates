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

## Where things are

| Change | Files |
| --- | --- |
| What `env()` compiles to, and its errors | `packages/core/src/compile.js`; components in `component-view.js` |
| Config and target rules | `packages/core/src/config.js`, `target.js` |
| The manifest and `BG302` | `packages/core/src/outputs.js`, `provenance.js` |
| A bundler's plugin | `packages/build-gates/webpack.js` (Rspack too), `plugin-core.js` (Rollup and Vite), `vite.js`, `esbuild.js`, `jest.js` |
| Commands | `packages/build-gates/cli.js`; `retire` in `packages/core/src/retire.js` |
| Proof that it works for users | `fixtures/consumer/<name>/check.mjs`, run by `npm run test:<name>` |
| User docs | `docs/guide/`; several checks build the code in them |

## Run less than everything

`npm test` takes several minutes. While you work:

1. `npm run test:core` for the core. It needs no build.
2. `npm run build` after a change to the core, before any consumer check:
   `packages/build-gates` uses a built copy of it.
3. The checks your change affects, such as `npm run test:vite`. To run several at once,
   pack once: `BUILD_GATES_PACKAGE=$(node scripts/pack-package.mjs <empty directory>)`.
4. `npm run test:docs` after a change to any Markdown file.

CI runs everything on Linux, with the oldest and newest hosts, and on Windows and macOS
with the newest. A new suite goes in the `systems` job of `ci.yml` too.

## What tends to go wrong

- A test that passes without the change proves nothing. Take the change out and see it
  fail.
- A string or a regular expression is not a parser. Bugs came from matching code in
  comments, strings and templates. Use the AST that is already there.
- Watch sessions and parallel builds are where the leaks were. If a change touches the
  manifest, run `MODEL_RUNS=1000 node packages/core/test/outputs-model.test.js`.
- Paths have backslashes on Windows, and a file that a watcher reads can't be replaced
  there for a moment. The helpers in `fixtures/consumer/support.mjs` handle both.
- Don't run many suites at once: file watchers miss events on a busy machine.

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
