# ADR 0012 — ESLint plugin

**Status:** Accepted. Proven by `npm run test:eslint` with ESLint 9.0.0 and
10.16.0 (issue #20). [ADR 0013](0013-environment-groups.md) extends the
nesting rules to groups.

## Context

The compiler enforces correctness (design seed §17, principle 4), but its
diagnostics appear only when a build or test runs. Issue #20 asked for editor
feedback on invalid environment names, and on nested gates that can never be
true: inside `if (env('DEV'))`, `env('PROD')` is always false. With
`env('DEV', 'QA')` (issue #18), such nesting is easier to get wrong.

## Decision

**Package.** The plugin is a subpath of the one package, `build-gates/eslint`,
like the adapters, so its rules always match the compiler they mirror and
release with it. ESLint is an optional peer, `^9.0.0 || ^10.0.0`; only flat
config is supported, the only config ESLint 10 has. ESLint 9.0.0 and 10.16.0
are hosts in the version matrix (ADR 0010).

**Rules.**

- `valid-gates` runs the compiler itself on the file and reports its
  diagnostics, so the lint result cannot disagree with the build (§17: "rules
  as mirrors of compiler diagnostics, not separate sources of truth"). Every
  target compiles the same calls, so one target finds every problem.
- `no-unreachable-gate` and `no-redundant-gate` share one analysis: for each
  `env()` call, the set of targets whose builds can reach it, from the
  enclosing `if`, `?:`, `&&`, and `||` conditions. A call that names none of
  them is always false; one that names all of them is always true. The
  analysis keeps, for each condition, a superset of the targets where it can
  be truthy and where it can be falsy, treating anything other than `env()`,
  `!`, `&&`, and `||` as either, so it reports only what it can prove. Code no
  target reaches is reported at its outermost gate only.

- `no-indirect-gate` (issue #168) reports an `env()` call whose value isn't used
  by a condition in the same expression: a default parameter, a property, an
  exported boolean, a `switch`. The removal cases show that bundlers can keep the
  gated code for these, and remove it for a direct condition. It is off by
  default: the value of a gate can be passed on with nothing at stake, as in
  `describe.runIf(env('PROD'))`.

  Issue #168 proposed searching the output for text from the branches that a
  target removes. That would find little: every bundler removes the branches of
  direct conditions once it minifies, and in the forms that stay, the compiler
  can't tell which code depends on the value.

The recommended config makes `valid-gates` and `no-unreachable-gate` errors and
`no-redundant-gate` a warning: a redundant gate is harmless, an unreachable one
is code that never ships.

**Config.** Found as the build finds it, from ESLint's working directory, or
from the `build-gates.config` setting. It is loaded once per process, as
ESLint loads its own config.

## Consequences

- The plugin adds no correctness guarantee; projects without it are equally
  safe.
- Control flow beyond conditions, such as early returns, is not analyzed. The
  rules may miss a fixed gate, but do not report one that is not.
- Editors keep a loaded config until the ESLint server restarts.
