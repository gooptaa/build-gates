# ADR 0013 — Environment groups

**Status:** Accepted (issue #24). Amends [ADR 0002](0002-config-and-target-resolution.md),
[ADR 0003](0003-compiler-transform.md), [ADR 0009](0009-build-manifest.md), and
[ADR 0012](0012-eslint-plugin.md).

## Context

`env('A', 'B')` (issue #18) is true when any of its names is the target. A
project with families of related targets (`E3-A`, `E3-B`, …) repeats the same
name lists across calls, and the lists drift when a target is added or
removed. ADR 0002 rejects unknown config keys, so a name for such a list needs
a decision.

## Decision

**Config.** An optional `groups` key maps a group name to a list of
environments:

```js
export default defineConfig({
  environments: ['DEV', 'QA', 'E3-A', 'E3-B'],
  groups: { E3: ['E3-A', 'E3-B'] },
});
```

`groups` must be a plain object. Each group name is a non-empty string that
is not also an environment name, and each group lists one or more configured
environments, each once. Order carries no meaning. Every violation fails
with `BG003`. A config without `groups`, or with an empty `groups`, is
unchanged in every respect.

**No nesting.** A group cannot list another group; the error says to list its
environments instead. Flat groups cannot form cycles, and each group's meaning
is readable in one place. Allowing nesting later would not break a config
written now.

**Targets stay environments.** A build has exactly one target, an
environment. A group given as the target fails with `BG002`, naming its
environments.

**Compiler.** `env()` takes environment and group names. A group stands for
its environments, so `env('E3', 'DEV')` is true in `E3-A`, `E3-B`, and `DEV`
builds. Naming the same name twice still fails with `BG101`, but overlap, such
as `env('E3', 'E3-A')`, is allowed: otherwise editing a group could break
modules that did not change. An unknown name fails with `BG102`, which lists
the groups as well as the environments.

**Digest and caches.** The config digest, and so every cache key, includes the
groups: a group's membership changes what a module compiles to without
changing the target. Group names and members are sorted before hashing, so
their order does not matter. A config without groups keeps the digest it had,
so existing caches and manifests stay valid.

**Manifest.** When the config has groups, the manifest has a `groups` field,
as in the config, after `environments`, so a reader can see what each group
meant for the build. `schemaVersion` stays 1: the field is optional, and a
manifest for a config without groups is byte for byte what it was.
`report --verify` detects a membership change through the digest.

**ESLint.** `valid-gates` runs the compiler and needs no change. The nesting
rules expand each group to its environments before comparing, so
`env('DEV')` inside `if (env('E3'))` is always false.

**Types.** `defineConfig` infers the environment names, so a group member
that is not one of them is a type error in an editor. The runtime check
remains the authority.

**CLI.** `validate --all-targets` and `test` run each environment, never a
group. `doctor` lists the groups with the environments.

## Alternatives considered

- **Nested groups.** Deferred: cycle detection and indirect meaning for a
  convenience no one has asked for yet.
- **Rejecting overlap.** Rejected, since a membership edit would fail builds
  of unrelated modules.
- **A group as a target.** Rejected: one build compiles for one environment.
  Building every member is `build-gates test --all-targets`.
- **A new manifest schema version.** Rejected; the field is optional and
  absent without groups.

## Consequences

- Earlier versions of `build-gates` reject a config with `groups` (`BG003`,
  unknown key), so mixing versions fails instead of misreading the config.
- Editing a group invalidates cached modules for every target, as any config
  edit does.
