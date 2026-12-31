# Coding agents

An agent that hasn't seen Build Gates tends to reach for what it knows: `process.env`, an
exported boolean, or a mock that makes a failing import pass. Those either don't compile or
quietly ship code to the wrong environment. Paste this into the `AGENTS.md`, `CLAUDE.md` or
rules file of your project, and replace the names:

```md
## Environment gates

Code that only some environments may ship is gated with Build Gates.

- Write `import { env } from 'build-gates/compile-time'` and put the call in the condition
  itself: `if (env('qa')) { … }` or `env('qa') ? a : b`.
- The names are in `build-gates.config.js`. Use string literals, never a variable.
- Don't store or export the result (`export const isQa = env('qa')`). Some bundlers then
  keep the gated code in every build.
- Don't use `process.env.NODE_ENV`, `import.meta.env` or a hostname to gate code by
  environment.
- If `build-gates/compile-time` can't be resolved, the plugin isn't running. Fix the build
  config. Never add a stub, an alias, a mock or an `external` for it.
- Every build and test run needs a target: `BUILD_GATES_TARGET=qa npm test`.

Check your work:

- `npx build-gates validate --all-targets src` compiles every gate for every environment.
- `npx build-gates list src` shows each gate and where it is true.
- After a production build, `npx build-gates scan dist --target prod --forbid "<text only qa has>"`.
```

## What the checks catch

An agent can't get these wrong without a failure: a missing plugin, a missing target, a
misspelled name, a computed name, and a library built for another environment. See
[errors](errors.md).

Two things pass the build and need a rule or a check:

- **A stored result.** Turn on
  [`build-gates/no-indirect-gate`](eslint.md#no-indirect-gate), so that the linter says so.
- **An alias or stub for the import.** [`build-gates doctor`](cli.md) doesn't see one.
  Review changes to the build config, and run `scan --forbid` in [CI](ci.md).

For errors in a form that a program can read, add `--format json`: see
[output for tools](ci.md#output-for-tools).
