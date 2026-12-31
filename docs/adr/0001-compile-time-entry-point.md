# ADR 0001 — Declare the compile-time entry without a runtime export

**Status:** Accepted for compiler development and the tested fixture profiles.

## Context

Application source needs a typed import that an adapter can erase. A reached
compile-time import left in the source must fail a supported build before the
build emits a shippable artifact. The check must survive removal of the adapter.

## Decision

Keep `build-gates/compile-time` as a package subpath with a `types` condition
and no runtime target. Preserve value imports until the compiler has processed
them. Successful transformation erases the import and resolves every recognized
call. RFC-001 verified this shape in a packed consumer using real resolvers.

In Rollup, the host configuration must treat `UNRESOLVED_IMPORT` as fatal
independently of the Build Gates adapter. With the stock warning policy, Rollup
can turn the unresolved bare import into an external dependency and emit the
bundle anyway. Production Rollup support requires shipping and testing the
strict profile, including the build with the Build Gates adapter removed.

## Alternatives considered

- A runtime throw module would move some omissions from the build to execution.
- A virtual module could supply an adapter-controlled entry, but the omitted
  adapter would still leave a bare unresolved import in Rollup.
- A real runtime fallback could mask configuration mistakes and silently ship
  the wrong target.

- A `default` target that only explains the failure, so that the error says to add
  the plugin (#146). Tested in December 2026 with the newest hosts:
  - A file with that text, which no tool can parse. Webpack, Rspack, Vite and esbuild
    point at the line. But a Vite server build then succeeds: Vite can resolve the
    package, so it leaves the import to Node. Without a target, that build fails.
  - A path that doesn't exist, with the message as its name. Every build failed, but
    only Rollup and Node print the name. The messages of Webpack, Rspack and Vite no
    longer say that the package doesn't export the path.

  The [errors guide](../guide/errors.md#missing-integration) quotes each tool's own
  message instead, and `npm run test:missing` checks that they are right.

## Consequences

Explicit externalization can bypass resolution even with the strict Rollup
warning policy. Supported profiles must keep the compile-time subpath in normal
resolution and document exclusions such as aliases or externals. Each adapter
must earn a support claim with tests of packed artifacts.

See the [compatibility record](../compatibility.md) for commands, exact versions,
and tested limitations. Public npm package boundaries remain open.
