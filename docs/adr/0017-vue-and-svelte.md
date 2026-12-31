# ADR 0017 — `env()` in Vue and Svelte components

**Status:** Accepted (issue #151). Amends [ADR 0003](0003-compiler-transform.md) and
[ADR 0005](0005-rollup-vite-adapter.md).

## Context

A `.vue` or `.svelte` file is compiled to JavaScript during the build, by the framework's
own plugin. Until now Build Gates rejected `env()` in one, so gating a component took a
module of its own. The obvious way around that, a boolean exported from a module and
tested in a Vue template, ships both sides.

## Decision

- **Compile the component before the framework does.** The Vite plugin runs first
  (`enforce: 'pre'`) and gets the file as written. It replaces the calls and hands on a
  component, which the framework's plugin then compiles. A literal in a template
  expression reaches the framework's compiler, so `v-if="true"` leaves nothing for the
  other side.
- **Read it as one JavaScript module.** `component-view.js` blanks everything but the
  scripts and the template expressions that name the import, with every position
  unchanged. Each expression becomes a statement. The compiler parses that text and
  applies its edits to the original, so its rules, scopes, messages and source maps are
  the same as in any module.
- **No framework's parser is needed.** Finding the expressions takes a small scanner:
  blocks, tags, attributes and braces. A dependency on `vue/compiler-sfc` or
  `svelte/compiler` would tie Build Gates to their versions.
- **When in doubt, fail.** An expression that doesn't parse, a name that the template
  declares, and a template in another language that names the import are errors. An
  expression that the scanner misses keeps its call, and the import is gone, so the page
  throws in every environment. It can't run the other side's code.
- **What isn't read is rejected.** The scanner isn't the framework's parser. If it missed a
  call, the import would go and the call would stay, and fail when the page runs. So a call
  with a quoted argument that isn't in a script, an expression, a comment or `v-pre` is
  `BG103`, even where it is only text.
- **Vite and Vitest only.** Webpack, Rollup and esbuild integrations load components in
  other ways, and each needs its own evidence. There the import still reaches resolution
  and the build fails.

## Consequences

- Build Gates relies on both plugins compiling the transformed code
  ([ADR 0015](0015-host-behavior.md)). If one read the file from disk, the import would
  remain and the build would fail.
- Requests for a part of a component (`?vue&type=…`), and `?raw` and `?url`, are skipped.
- `v-show` keeps both sides, because Vue renders both. The guide says so, and the check
  shows it.
- Both scripts of a component share one scope, so in Svelte a name that both declare is an
  error in a component that uses `env()`.
