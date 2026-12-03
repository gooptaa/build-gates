# Build Gates — Project Seed and Engineering Handoff

- **Working project name:** Build Gates
- **Document purpose:** Authoritative starting context and implementation plan for coding agents creating a new, independent open-source repository
- **Status:** Design seed, not an implemented specification
- **Prepared:** December 3, 2026
- **Audience:** Software-engineering agents, maintainers, reviewers, and future contributors

> **One-sentence mission:** Build Gates is a build-time, configuration-driven conditional-compilation tool for JavaScript and TypeScript that replaces environment predicates with compile-time constants, enables bundlers to eliminate disabled functionality, and makes a missing or broken integration fail loudly instead of silently shipping the wrong code.

## 0. Instructions to an incoming coding agent

Read this document in full before writing production code. Preserve the **project invariants** and distinguish **decided product requirements** from **proposed implementation mechanisms**. In particular, **do not assume the type-only/no-runtime entry point works safely across all toolchains until a proof-of-concept demonstrates it**.

This document records an extended architecture conversation. It is intentionally more thorough than a normal README: it provides rationale, a previous failure mode, design boundaries, implementation candidates, tests, acceptance criteria, and phased work. It is not an instruction to implement everything at once.

**First actions:**

1. Set up an independent repository, without copying employer-owned source, documentation, or private assets.
2. Confirm that the chosen package/repository name is usable; **“Build Gates” is a working name, not a verified available npm package or trademark**.
3. Execute the **fail-loud compilation spike** in Section 10 before investing in the compiler or many adapters.
4. Implement and test one small end-to-end path: config -> active target -> source transform -> successful build with integration -> failed build without integration.
5. Expand adapters only after the core API semantics and validation are stable.
6. Maintain a decision log (`docs/adr/`) for changes to the constraints in this document.

See the [ingestion roadmap](roadmap.md) for current status and the first work package. Use reasonable technical defaults and implement in small, reviewable increments. Do not present hypothetical behavior as tested behavior. When blocked by a design tradeoff, document the alternatives and evidence; avoid silently weakening safety properties.

---

## 1. Executive summary

Build Gates provides a developer-facing call such as:

```ts
import { env } from 'build-gates/compile-time';

if (env('E3')) {
  initializeNewExperience();
}
```

A build configured for `E3` transforms `env('E3')` to `true`; a build for `E2` transforms it to `false`. A standard production optimizer can then remove unreachable branches and, subject to normal module-side-effect semantics, unused dependencies. The application never consults a runtime environment flag, remote service, or runtime Build Gates implementation.

The valid environment names come from application configuration, not hard-coded package exports. The active target is supplied **explicitly per build/test invocation**. JavaScript expressions provide nesting and composition:

```ts
if (env('E2') || env('E3')) {
  initializeNextPlatform();
  if (env('E3')) enableExperimentalPath();
}
```

**Defining safety property:** A source file importing and using the Build Gates compile-time API should **not compile into a shippable artifact if the Build Gates transformer has not run**. The proposed technique is a type-declared but deliberately non-resolvable runtime module specifier. The build-tool adapter removes that import only after correctly resolving all uses. This mechanism must be validated independently for every supported build and test tool.

**Product boundaries for v1:** The primary API is **expression-level conditional compilation**, not arbitrary deletion of syntactically invalid or incomplete source fragments. Some of the old tool's power is intentionally traded for safety, ordinary IDE behavior, a smaller grammar, and broad bundler compatibility. Do not promise that unused static imports disappear when importing their modules could have side effects.

---

## 2. Why missing integration must fail

A comment-based directive remains valid, inert source when its transformer is absent.
A build can ship the wrong behavior if the intended early targets pass through the
same code and tests exercise only those targets. Installing a package alone does
not configure its build or test integration.

Build Gates must fail when the adapter is absent or skipped and the build reaches
the compile-time import. Require an explicit valid target, enforce validation in
the compiler, exercise failure controls, and record the compiled target.

---

## 3. Product goals, non-goals, and core guarantees

### 3.1 Goals, in priority order

**P0 — correctness and fail-loud integration**

1. Environment checks are always resolved at build time, never by an application runtime implementation.
2. Build and test integrations fail if the target is missing/unknown, a predicate is malformed, or a compile-time import remains unresolved.
3. Source relying on Build Gates fails to build when its integration is omitted, for **tested and supported toolchain configurations**.
4. Each adapter uses one shared semantic transform and diagnostic model.
5. The same source and selected target yield the same semantic result across supported adapters.

**P1 — developer experience**

6. Ordinary JS/TS Boolean logic, nesting, and type checking work naturally.
7. Configuration specifies valid environment names without requiring a hand-maintained exported function for each one.
8. TypeScript and JavaScript, including JSX and TSX, are supported in practical applications.
9. Source maps, useful diagnostics, fast rebuilds, and explicit configuration make integrations approachable.
10. CLI tools can validate the environment matrix and support release pipelines.

**P2 — output quality and ecosystem**

11. Disabled branches become statically unreachable and can be pruned by the optimizer.
12. Bundler-specific dead-code and module-pruning behavior is measured and documented honestly.
13. Practical adapters exist for Webpack, Rollup, esbuild, Vite, and eventually Rspack; test integrations are addressed explicitly.
14. Build manifests expose the target and useful provenance.

### 3.2 Explicit non-goals for v1

- Runtime feature flagging, user segmentation, percentage rollouts, remote config, or dynamic evaluation after deployment.
- A fully general macro language, arbitrary-text preprocessing, or support for syntax-invalid source that only becomes valid after conditional removal.
- Automatically eliminating **all** unused static imports in the presence of module side effects.
- Runtime mutation of a build's selected environment.
- Transparent support for every build tool, language extension, or framework on day one.
- A claim that a static compiler can prove all user-code behaviors safe, or that ordinary type checking can be bypassed for excluded branches.
- Automatic use of implicit modes (`production`, `development`, `NODE_ENV`, Vite mode) as the release target.
- Importing any former employer's proprietary repository, documentation, source, identifiers, CI configuration, or tests.

### 3.3 Guarantees versus caveats

| Statement | Intended status |
| --- | --- |
| `env('E3')` resolves to a literal `true`/`false` for a known target | **Core guarantee** |
| Incorrect or absent target is a compile error | **Core guarantee** |
| Unknown environment identifier is a compile error | **Core guarantee** |
| Recognized compile-time imports do not remain in successfully transformed source | **Core guarantee** |
| Missing transformer causes a failed build wherever a compile-only API import is retained | **Required integration test**, not an assumption |
| Disabled `if` branches disappear from optimized production outputs | **Tested per supported bundler and configuration** |
| Every imported module referenced only from a disabled branch disappears | **Not guaranteed**; side effects matter |
| Conditionally excluded source is ignored by TypeScript before transformation | **Not guaranteed**; it is normally still type checked |
| Unreferenced files containing Build Gates usage cause the overall build to fail | **Not intrinsically guaranteed**; may require an opt-in repository scanner |
| Any arbitrary user build configuration can never bypass failure | **Not possible to promise**; externalization, aliases, loader order, and toolchain optimizations must be tested |

---

## 4. Audience and representative use cases

**Primary users:** Teams with parallel release trains, staged rollout environments, branch-to-main integration needs, incompatible-by-environment feature implementations, or code that must be excluded from some build artifacts.

**Representative scenarios:**

1. An E3 feature is developed alongside E1/E2 releases without a long-lived source branch.
2. Developers need nested conditions such as “E2 or E3, but with additional behavior only in E3.”
3. CI builds and tests each supported environment from the same commit.
4. An application uses a feature only in one target; production optimizers remove its unreachable code.
5. A team accidentally adds the import but forgets its bundler plugin: production compilation **fails**.
6. A team tries `env('E99')` even though config allows E0–E3: compilation **fails**.
7. QA wants to identify which target and source revision produced a particular artifact.

This is primarily a **release-target mechanism**, not a substitute for service-config or security authorization.

---

## 5. Semantic model

### 5.1 Single active target

For v1, each compilation has **exactly one** active target (for example `E2`). The configured names form a closed set:

```js
// build-gates.config.mjs — proposed v1 shape
import { defineConfig } from 'build-gates/config';

export default defineConfig({
  environments: ['E0', 'E1', 'E2', 'E3'],
});
```

The active target comes from an explicit CLI/build option, such as:

```sh
BUILD_GATES_TARGET=E3 vite build
# or via a Build Gates command/wrapper, if implemented:
build-gates validate --target E3
```

The adapter reads the named configuration and target; if either cannot be resolved unambiguously, it fails. Do **not** silently assume `E0`, `E3`, `development`, or `production`.

**Why not put the target in the config file?** The same source/config should produce different environment artifacts without changing a tracked file. Build invocation owns the selected target; shared config defines what is allowed.

### 5.2 Predicate definition

`env(name)` is a pure **compile-time predicate**:

```
env(name) = (name === selectedBuildTarget)
```

`env('E3')` is true only in an E3 build. It is **not** a relative version comparison; it is not automatically true in E4. Conditionals compose through JavaScript's ordinary operators, so `env('E1') || env('E2')` is how to express membership in multiple environments.

### 5.3 Why a function instead of generated exports

Discussed alternative:

```ts
import { E3 } from 'build-gates/compile-time';
if (E3()) { /* ... */ }
```

This makes the API attractive but would require custom export sets/declarations or permissive exports that defeat environment-name validation. The preferred starting API is:

```ts
import { env } from 'build-gates/compile-time';
if (env('E3')) { /* ... */ }
```

It is easier to implement consistently. A generated typed client or named helpers could be added later if clearly valuable.

### 5.4 Validation policy

**Supported v1 call shape:** one literal string argument with a configured name.

```ts
env('E3');           // valid
env('MISSING');      // ERROR: not in configured environments
env(targetFromApi);  // ERROR: cannot resolve dynamically
env();              // ERROR
// @ts-expect-error -- expected to be rejected by compiler too
env('E3', 'E2');     // ERROR
```

Reject optional chaining of `env`, `new env`, `env.call(...)`, reassignments, taking `env` as a value, computed invocation, spreading into an argument, or any unrecognized use. For v1, allow the direct named import and a local alias, e.g. `import { env as buildEnv } ...; buildEnv('E3')`. Namespace imports can be deferred, but if present they must not silently pass through.

Compile-time validation **must work for JavaScript even without TypeScript**. Types are advisory developer experience, not the enforcement point.

### 5.5 Scope and environment identity

The transformer recognizes the **binding imported from the exact compile-only specifier**, not any identifier text named `env`:

```ts
import { env as gate } from 'build-gates/compile-time';
const env = () => 'a completely different function';

if (gate('E3')) { /* compile-time */ }
console.log(env()); // ordinary runtime code
```

Unrelated identifiers and property names must never be rewritten. Shadowed aliases need scope-correct handling.

### 5.6 Build reproducibility

- Normalize and validate names (choose and document case sensitivity; **recommend strict case-sensitive names**, no implicit canonicalization).
- Reject duplicate names and empty environment sets.
- Keep config resolution deterministic; avoid implicit `.env` precedence surprises.
- Ensure the active target participates in transform/build cache keys.
- Treat config changes as invalidation dependencies for watch and persistent builds.
- If arbitrary programmatic config is supported, clearly document that loading a project config executes local project code.

---

## 6. Intended developer experience and examples

### 6.1 Ordinary branch gating

```ts
import { env } from 'build-gates/compile-time';

export function bootstrap() {
  if (env('E3')) {
    startNextExperience();
  } else {
    startLegacyExperience();
  }
}
```

For E3, the transform produces approximately:

```ts
export function bootstrap() {
  if (true) startNextExperience();
  else startLegacyExperience();
}
```

For E2, it produces `if (false)` instead. The transformer may optionally fold/prune branches, but **literal replacement and removal of the compile-only import are mandatory; branch pruning can initially be delegated to the build optimizer**.

### 6.2 Nested conditions

```ts
if (env('E2') || env('E3')) {
  initializeNextPlatform();
  if (env('E3')) {
    enableExperimentalEndpoint();
  }
}
```

This API uses standard Boolean semantics and lexical nesting. An optional future diagnostic may identify a branch that can never be reached under any configured target, but is not essential for first release.

### 6.3 JSX / TSX

```tsx
import { env } from 'build-gates/compile-time';

export function Dashboard() {
  return <main>{env('E3') && <NewPanel />}</main>;
}
```

Do not promise the static import of `NewPanel` is removed unless the bundler can safely prune its module.

### 6.4 Avoiding side-effectful static imports

```ts
import { env } from 'build-gates/compile-time';
import { initializeE3 } from './experimental';

if (env('E3')) initializeE3();
```

In an E2 build, `initializeE3()` is unreachable; however `./experimental` might execute top-level side effects. The bundler may legitimately retain it. `sideEffects` metadata can help **if accurate**, but users must not be instructed to mark side-effectful modules as pure just to improve pruning.

Where exclusion of the dependency itself is necessary:

```ts
if (env('E3')) {
  void import('./experimental').then(({ initializeE3 }) => initializeE3());
}
```

An optimizer may remove the E3-only dynamic-import branch (and its chunk) from an E2 production build; actual results and async behavior must be checked per bundler. Dynamic import changes control flow and may require asynchronous initialization. Another future option is **build-time module substitution**, selecting a concrete implementation at resolution time without a runtime async boundary.

### 6.5 Code that remains outside the supported model

```ts
// NOT supported as conditional compilation of two duplicate declarations:
if (env('E3')) {
  export const feature = newVersion; // invalid JavaScript syntax
}
```

You cannot place arbitrary `import` or `export` statements inside `if`. You also cannot maintain two syntactically invalid conflicting fragments and expect Build Gates to repair the file before parsing. Arbitrary source-region preprocessing is outside v1. Document alternatives using environment-selected modules or restructured ordinary code.

### 6.6 TypeScript checks all branches

TypeScript often checks the *original* source before the Build Gates transform. Therefore even an E3-only branch may need to type-check during an E2 build. A module only relevant to E3 may still participate in the type-checking graph. Do not imply environment gating is the same as excluding code from TypeScript program analysis.

---

## 7. Proposed API and package shape

**Preferred public API (subject to the integration spike):**

- `build-gates/compile-time` — **type-declared, intentionally non-runnable pseudo-module**, exposing `env(name)` to application source.
- `build-gates/config` — actual runtime module for build configuration and `defineConfig`.
- `build-gates/webpack` — Webpack adapter (loader and, if needed, a plugin).
- `build-gates/rollup` — Rollup adapter.
- `build-gates/esbuild` — esbuild adapter.
- `build-gates/vite` — Vite adapter wrapping/adjusting the Rollup/Rolldown-compatible transform.
- `build-gates/rspack` — Rspack integration, potentially delegating to the Webpack-compatible loader after explicit tests.
- `build-gates/jest` — Jest transformer integration or composition helper.
- `build-gates/cli` or `build-gates` command — target validation, all-target testing, diagnostics, and build manifest support.

**Publication strategy:** Start with one published package and subpath exports if that keeps releases/configuration simple; internally use a workspace with separate packages for `core`, adapters, tooling, tests, and examples. Split published packages only when dependencies, peer-dependency boundaries, or maintenance justify it. Keep the application-facing API stable regardless.

**Proposed minimal typing:**

```ts
// declarations for the compile-only pseudo-module
export declare function env(name: string): boolean;
```

Project-specific literal unions generated from config would improve autocomplete and early type errors, but are not required to establish correctness because the transformer validates names. Optional generated declarations should **never be the only validator**.

### 7.1 Config interface candidate

```ts
export interface BuildGatesConfig {
  environments: readonly string[];
  // Optional later: include/exclude globs; diagnostic preferences;
  // provenance options; framework-specific settings.
}

export function defineConfig<T extends BuildGatesConfig>(config: T): T;
```

**Recommendation:** Prefer a straightforward `.mjs` config for the initial implementation and robust TypeScript inference through JSDoc if useful. A `.ts` config is a nice developer experience, but requires a deliberate config-loader design and testing; don't assume Node will run it in every supported version or mode.

### 7.2 CLI surface candidate

```sh
build-gates validate --target E2
build-gates validate --all-targets
build-gates doctor
build-gates report --artifact ./dist
build-gates test --all-targets -- <test-command>
```

This is a **proposed** interface, not an obligation to ship every command in v1. In particular, “all-targets validation” must define what it actually checks; merely parsing source with each Boolean value is not equivalent to running full builds and tests.

---

## 8. Compiler-core design

### 8.1 Pure, adapter-neutral transformation

Aim for a narrow entry point:

```ts
interface TransformOptions {
  id: string;
  target: string;
  environments: readonly string[];
  sourceMap?: boolean;
}

interface TransformResult {
  code: string;
  map?: unknown;
  changed: boolean;
  // structured diagnostics and/or a transform summary
}

function transformSource(source: string, options: TransformOptions): TransformResult;
```

The compiler core must not know about Webpack context objects, Rollup plugin hooks, Jest cache configuration, or esbuild callbacks.

### 8.2 Recommended transform stages

1. **Validate input configuration and active target.** Reject invalid/duplicate config entries and missing target.
2. **Fast-path source screening** may skip files with no relevant import, without modifying their source. Avoid unsafe regex-only rewriting.
3. **Parse** supported JS/TS/JSX/TSX with an AST parser capable of reliable source ranges. Evaluate parser candidates such as Babel parser, Oxc, or SWC for syntax coverage and maintenance cost; choose based on a measured spike.
4. **Resolve compile-time imports by binding.** Record the imported `env` identifier (including local aliases). Detect unsupported import forms or unused/escaped bindings.
5. **Find referenced calls.** Validate they are direct calls to that binding with one literal configured string; reject dynamic args or runtime-escape usages.
6. **Replace each call expression** with literal `true` or `false` using the selected build target.
7. **Remove the compile-time import declaration.** Never leave a reachable `require()`/`import` of the pseudo-module in a successful transform. Avoid damaging other imports in the source file.
8. **Generate accurate source maps** and preserve original formatting as much as practicable.
9. **Optionally perform safe constant folding** in a separate, well-tested pass. No v1 requirement to build a full optimizer.
10. **Return structured diagnostics and counts**, e.g. predicates resolved and target used, so adapters and CLI can report provenance.

A parse-plus-surgical-edit approach (AST for semantics; source-range edits such as MagicString for generation) is preferable to reparsing/reprinting entire files if it offers adequate source map fidelity and performance. Never transform by global string replacement or assume `env` text denotes a Build Gates binding.

### 8.3 Supported file kinds and transform ordering

Prioritize `.js`, `.mjs`, `.jsx`, `.ts`, `.tsx` with ESM syntax; include `.mts`/`.cts` after testing. For JSX/TSX, the Build Gates transform ideally runs **before JSX lowering** and before a transpiler erases or changes the compile-only imports. In Webpack loader chains, loader execution ordering is significant; in Vite and Rollup, choose the appropriate early transform hook. Test every documented example with TypeScript + JSX and with source-map chaining.

Do not silently process arbitrary Vue SFC, Svelte, CSS, MDX, template languages, or macros as though they were ordinary TS/JS modules. Each requires its own integration contract or extraction phase.

### 8.4 Diagnostics

Errors should be structured with stable identifiers, filename, line/column, offending text when safe, and actionable remediation. Illustrative codes:

- `BG001` — no active target supplied.
- `BG002` — target not present in configured environments.
- `BG003` — malformed, duplicate, or invalid environment names/configuration.
- `BG101` — `env()` argument must be one string literal.
- `BG102` — unknown environment name in source.
- `BG103` — unsupported use of the compile-time API binding.
- `BG104` — failed to parse a source module that uses Build Gates.
- `BG201` — compile-only import remains after transformation (internal invariant violation).
- `BG301` — multiple conflicting Build Gates adapters or mismatched config/target detected.

The precise codes can change before v1; stability and testability matter more than these numbers. Return nonzero build/test status on errors. Do not merely log a warning and continue.

### 8.5 Performance and caches

- Transform only eligible source files; avoid traversing all `node_modules` by default.
- Cache results keyed by source contents, target, normalized config digest, compiler version, parser settings, and feature options.
- Support watch invalidation when config changes; don't reuse results across E2 and E3 builds.
- Preserve bundler-specific cache/source-map conventions.
- Include regression fixtures for large TSX files, many predicate calls, and incremental rebuilds.

---

## 9. The fail-loud compilation contract

The central design requires **two separate things**:

**A. Source opt-in:** Every source module using the feature imports a compile-time binding with a runtime-visible import statement.

**B. Build-time erasure:** A correctly configured adapter resolves the call sites and removes the import **before** normal runtime module resolution/packaging. Without that step, the import must be unresolvable or otherwise cause a hard compilation failure.

### 9.1 Preferred packaging experiment

Use package `exports` to expose declaration types for the pseudo-module while withholding a normal runnable export. This is **illustrative only; do not copy it into a release without integration tests**:

```json
{
  "name": "build-gates",
  "exports": {
    "./compile-time": {
      "types": "./dist/compile-time.d.ts"
    },
    "./config": "./dist/config.js",
    "./rollup": "./dist/rollup.js"
  }
}
```

TypeScript recognizes the `types` condition in supported package-resolution modes, whereas ordinary runtime resolution does not normally recognize it. The absence of an `import`, `require`, or `default` runtime target should prevent ordinary resolution of `build-gates/compile-time`. **This must be verified against TypeScript module resolution modes and actual runtime/bundler resolvers.** An alternative deliberately invalid runtime export target may be needed for some tools; do not rely on an undocumented quirk.

The config and plugin entry points **must** remain genuinely importable by Node/build tools. Only the application-facing compile-time pseudo-module is non-runnable.

### 9.2 Failure-mode matrix

| Condition | Required observable outcome |
| --- | --- |
| Package not installed, source imports pseudo-module | Resolution/type-check/build failure |
| Package installed, adapter omitted | Build failure from unresolved pseudo-module, or an equivalent hard error |
| Adapter installed but not applied to the source file | Build failure when module is included in the build |
| Adapter executes, target omitted | Hard diagnostic, no successful artifact |
| Adapter executes, target unknown | Hard diagnostic, no successful artifact |
| Source uses unknown `env('E99')` | Hard diagnostic |
| Source uses `env(variable)` | Hard diagnostic |
| Adapter runs and transforms correctly | No runtime pseudo-module dependency remains |
| Jest/test transform omitted for tested modules | Hard test failure rather than pass-through behavior |
| Source file with flags is not reached by any build entry | No intrinsic guarantee; optional source scan/doctor can detect |
| Bundler marks pseudo-module external or aliases it | **Potential bypass**; should be explicitly prohibited or detected for supported profiles |

### 9.3 What not to do

- **Never export a harmless runtime fallback** such as `env: () => true`, `env: () => false`, or `env: () => process.env...`. This recreates the possibility of silent semantic drift.
- Never allow the adapter to return unmodified source after a transform error.
- Never depend entirely on a `postinstall` hook, README instruction, optional ESLint plugin, or CI wrapper for correctness.
- Never assume any tool will preserve unused imports without checking its import-elision behavior.
- Never declare the fail-loud contract proved by a single passing unit test; the important cases are **negative real-build integration tests**.

### 9.4 Bounded nature of the guarantee

A tool cannot force a build to inspect source files outside the build graph, and users can configure arbitrary externals, aliases, transformers, and runtime mocks. Build Gates should state an honest guarantee: **for supported toolchains/configurations, every reached module using its compile-time API must either be transformed correctly or fail to build**. Optional repository scanning, a `doctor` command, or CI validation can broaden coverage but does not change the fundamental boundary.

---

## 10. The first implementation spike: prove the contract

**Do this before implementing a large compiler or packaging many adapters.** Create throwaway fixture packages in the repository to test whether compile-time imports can type-check while remaining non-resolvable at runtime.

### 10.1 Spike acceptance checklist

1. A minimal package publishes or locally links `build-gates/compile-time` declaration types with **no runnable export**.
2. A tiny `.ts` and `.tsx` file importing `env` passes TypeScript `noEmit` in the project’s documented modern `moduleResolution` settings.
3. Without any Build Gates adapter, production builds **fail** using at least Webpack, Rollup, and esbuild; also test Vite and Rspack as the project expands.
4. With a trivial prototype adapter replacing the call and removing the import, equivalent production builds **succeed**.
5. With the adapter present but target omitted or invalid, the build **fails**.
6. With the adapter attached to the wrong file extension or otherwise skipped, the build **fails**.
7. For a Jest fixture, omitted transform makes tests fail, not silently pass, in the supported CommonJS/ESM execution modes.
8. Capture what happens in dev-server mode, TS transpilation mode, minified builds, and watch mode.
9. Verify the pseudo-module cannot simply be treated as a successful externalized import in the supported default profiles.
10. Record the tested tool versions/configuration and the exact outcome in `docs/compatibility.md`.

If this scheme fails in a major toolchain, **solve that before expanding scope**. Alternatives include a dedicated missing-integration throw module (provided it cannot silently run in production), a bundler-resolved virtual module, additional compile-time assertions, or an adapter-specific protocol. Evaluate their real failure behavior rather than selecting based on elegance alone.

### 10.2 Critical negative test example

```ts
// fixtures/no-plugin/src/index.ts
import { env } from 'build-gates/compile-time';

if (env('E3')) console.log('E3 marker');
```

A normal `webpack --mode production`, `rollup`, or `esbuild --bundle` invocation **without** the Build Gates integration must exit nonzero. A success with a residual import, stub, or untransformed `env()` is a design blocker, not an acceptable warning.

---

## 11. Build-tool integrations

Every adapter should consume the same shared config resolver and compiler core, expose the active target explicitly, participate in caching/watch invalidation, and pass through compiler diagnostics without downgrading them.

### 11.1 Webpack

**Likely shape:** loader applied to JS/TS/JSX/TSX source, optionally paired with a plugin for config validation, manifest emission, and compiler-level assertions. The loader must operate before dependent module resolution and ideally before other transpilers erase important imports. Webpack's `use` loaders run right-to-left, so carefully document actual configuration order rather than relying on an intuitive left-to-right reading.

Candidate consumer configuration:

```js
// illustrative only; exact export/loader API must be implemented and tested
module.exports = {
  module: {
    rules: [{
      test: /\.[cm]?[jt]sx?$/,
      exclude: /node_modules/,
      use: [
        { loader: 'babel-loader' },
        { loader: 'build-gates/webpack', options: { target: process.env.BUILD_GATES_TARGET } }
      ]
    }]
  }
};
```

Do not publish this example until verified against your loader export and ordering. Consider a plugin helper that inserts the correct rule automatically to reduce manual-configuration errors. Correctness of the *negative* misconfiguration test remains necessary.

### 11.2 Rollup

Use a `transform` hook to run the shared compiler before ordinary module graph processing. Return transformed `code` and `map`, skip virtual/dependency modules safely, and use watch hooks to invalidate on config changes. Ensure plugin order works with TypeScript/JSX preprocessing. Test that the compile-only import disappears before `@rollup/plugin-node-resolve` tries to resolve it.

### 11.3 esbuild

Use plugin `setup` with `onLoad` (and `onResolve` if needed) to provide transformed contents and the correct loader (`js`, `jsx`, `ts`, `tsx`) for real source files. Preserve compatibility with the host's existing plugin graph; esbuild's `onLoad` plugins can compete for ownership of file loading. **Do not assume returning nothing from a handler causes the transformer to run.** Test composition and failure modes with other file-processing plugins.

### 11.4 Vite / Rolldown

Offer a Vite-specific plugin with explicit `enforce: 'pre'` or equivalent verified ordering, handling both dev and build modes. Modern Vite 8 uses Rolldown; its plugin interface is designed for Rollup/Vite compatibility, but dev-server, module resolution, optimization, and HMR behavior still deserve dedicated tests. Avoid assuming a Rollup plugin alone covers every Vite lifecycle edge case.

Candidate usage:

```ts
// illustrative — exact API subject to adapter implementation
import { defineConfig } from 'vite';
import buildGates from 'build-gates/vite';

export default defineConfig({
  plugins: [
    buildGates({ target: process.env.BUILD_GATES_TARGET }),
  ],
});
```

A missing `BUILD_GATES_TARGET` should cause a clear failure, including in dev mode. Document an explicit dev target setting rather than silently using Vite's mode.

### 11.5 Rspack

Rspack aims for substantial Webpack loader compatibility, so first test whether the shared Webpack loader works as-is. Do not claim full compatibility without dedicated fixtures: source maps, loaders, watch/cache, module rules, and plugin hooks may differ. Publish a distinct adapter only if it materially improves stability or developer experience.

### 11.6 Jest and other test runners

Jest supports custom transformers, but applications typically already use `babel-jest`, `@swc/jest`, `ts-jest`, etc. Build Gates must either compose with an existing transformation or provide a reliable wrapper, preserving their existing TS/JSX and ESM/CJS semantics. It is not acceptable to replace a preexisting Jest transformer and inadvertently break unrelated tests.

Tests must explicitly target an environment. An all-target script can rerun Jest once per configured target, with a cache key that includes that target. A misconfigured Jest pipeline should fail as clearly as a misconfigured bundler pipeline.

Vitest typically uses Vite's plugin system, but confirm execution and dependency transformation behavior. Other tools (Babel, SWC, Next.js, Turbopack, Metro, Bun, Deno) should be **discovery/compatibility items**, not implied support.

---

## 12. Dead-code elimination: precise promises

### 12.1 Three separate stages

1. **Predicate elimination:** Build Gates changes `env('E3')` to a literal Boolean. **Direct Build Gates responsibility.**
2. **Unreachable-code elimination:** A bundler/minifier removes a branch guarded by `false`, perhaps folding `if (true)`. **Build optimizer responsibility**, unless Build Gates adds its own constant-folding pass.
3. **Module elimination:** The dependency graph and associated modules/chunks are pruned when safe. **Bundler behavior dependent on syntax, module side effects, configuration, and output mode.**

Do not conflate these stages in marketing or tests.

### 12.2 Static-import side effects

```ts
import { expensiveFeature } from './feature';
import { env } from 'build-gates/compile-time';

if (env('E3')) expensiveFeature();
```

In E2, `expensiveFeature()` is unreachable; however the imported module may execute side effects at top level. A bundler may preserve it. Marking a module as side-effect-free using package metadata is an **assertion by the developer**; it is not a free optimization switch. Never suggest applying `sideEffects: false` indiscriminately.

### 12.3 Alternatives when module exclusion is critical

- Make expensive features pure and statically tree-shakeable when possible.
- Put an isolated feature behind a conditional `import()` and verify output chunks; document that imports are asynchronous.
- Use explicit target-specific entry points or build-time module substitution when synchronous initialization is needed.
- Consider a later **resolver-level Build Gates API** if measured use cases justify it.
- Defer the former arbitrary-source-region preprocessor until there is a convincing design that makes its usage fail-loud too.

### 12.4 Bundle fixture matrix

Create small apps for each supported bundler with these cases:

1. False branch with a marker string or function call; confirm absent in optimized production output.
2. True branch; confirm behavior remains correct.
3. Unused pure static import; measure whether module disappears.
4. Static import with side effect; confirm behavior is **not silently changed** by over-aggressive Build Gates removal.
5. False-branch `import()`; confirm no unwanted chunk when bundler supports eliminating it.
6. Nested expressions and JSX conditions; verify each target's runtime behavior.
7. Build with minification off; document whether the branch still appears (literal replacement is enough for compiler correctness, not necessarily file-size reduction).
8. Dynamic import with side effects / async sequencing; test semantics instead of just searching emitted text.

Inspect emitted files and, where possible, execute bundles in controlled fixtures. Bundle-size measurements can be published as supporting evidence, not universal guarantees.

---

## 13. Validation, testing, and quality strategy

### 13.1 Unit tests: compiler core

Test at least:

- Simple true/false replacement for every configured target.
- OR/AND/NOT combinations, ternary expressions, nested blocks, short-circuit expressions, and JSX expressions.
- Direct imports and local aliases; reject unsupported namespaces, reexports, and dynamic uses.
- An unrelated local function named `env` must be untouched.
- Scope shadowing of an imported alias must not rewrite the wrong binding.
- Unknown environment names; duplicate config names; missing active target; invalid argument count/types.
- Source syntax kinds: `.js`, `.mjs`, `.jsx`, `.ts`, `.tsx`, then `.mts`/`.cts` when supported.
- Existing comments, strings containing `env(`, multiline imports, line endings, source maps, and unicode locations.
- Import-removal correctness without accidental removal of neighboring source.
- Parser errors and diagnostic line/column accuracy.
- Transform idempotence where meaningful; transformed source has no pseudo-module import.
- No accidental effect on unrelated imports/expressions.

### 13.2 Integration tests: positive and negative

Every supported adapter requires real builds with:

- Correct target and plugin: successful output and expected runtime behavior.
- **No plugin**: failed build.
- **Wrong plugin order**: actionable failure, not silent success.
- **Missing target**: failed build.
- **Unsupported target**: failed build.
- **Missing configuration**: failed build.
- **Target changed between builds**: output and caches reflect the new target.
- **Source map generation**: meaningful original source positions.
- **Watch-mode config changes**: invalidation and output consistency.
- **TypeScript noEmit**: import declarations resolve for supported modes.
- **App consuming the published tarball**, not merely workspace symlinks.

Use a tested version matrix and explicit supported version ranges. Incompatible combinations should be documented rather than implicitly claimed.

### 13.3 Multi-environment behavior

Make a fixture with E0/E1/E2/E3 and a truth table. For each target:

- Build succeeds.
- Exactly that target's predicates become true.
- Else/OR/nesting behavior is correct.
- No call sites or pseudo-module imports survive.
- Tests run with the corresponding target, with cache isolation.

### 13.4 Property / fuzz testing (later)

Generate Boolean expressions from configured target names and compare the compiler's replacement results with direct evaluation of their simple truth tables. Fuzz relevant AST shapes and escaping, but do not treat fuzz tests as a substitute for negative toolchain builds.

### 13.5 Definition of done for any adapter

An adapter is **not complete** when a happy-path demo works. It is complete when its misconfiguration tests, dev/prod fixtures, TypeScript/JSX cases, source maps, config cache invalidation, and documentation pass on a defined compatibility matrix.

---

## 14. Repository and package architecture

A reasonable initial workspace:

```text
build-gates/
├── BUILD_GATES_PROJECT_SEED.md         # This document, while useful
├── README.md                           # Concise public getting started
├── AGENTS.md                           # Agent conventions + links to this seed
├── package.json
├── pnpm-workspace.yaml                  # Or another familiar workspace manager
├── packages/
│   ├── core/                            # Config validation, AST transform, diagnostics
│   ├── build-gates/                     # Public package/export surface and CLI
│   └── adapters/                        # Webpack, Rollup, esbuild, Vite, Jest, Rspack
├── fixtures/
│   ├── webpack/
│   ├── rollup/
│   ├── esbuild/
│   ├── vite/
│   ├── rspack/
│   ├── jest/
│   └── no-plugin/                       # Mandatory negative-control fixtures
├── examples/
│   ├── vanilla-ts/
│   └── react-tsx/
├── docs/
│   ├── architecture.md
│   ├── safety-model.md
│   ├── compatibility.md
│   ├── tree-shaking.md
│   ├── migration-from-runtime-flags.md
│   └── adr/
├── .github/workflows/
│   ├── ci.yml
│   └── release.yml
└── LICENSE
```

This is a **suggestion**, not a demand to create empty boilerplate packages. Start compact, then split when necessary. Recommended baseline: TypeScript, ESM-first packaging, a consistent formatter/linter, Node LTS versions explicitly defined in CI, reproducible lockfile, and small dependency surface. Prefer pure functions in the core.

**Key module boundaries:**

- **Core compiler:** accepts source, normalized config, target; emits edits/map/diagnostics.
- **Config loader:** resolves paths, validates options, returns immutable normalized config; caching and file watching.
- **Adapters:** translate host lifecycle into core calls and propagate errors/source maps.
- **CLI:** ergonomic orchestration and validation; no duplicate compiler semantics.
- **Public pseudo-module:** declarations/marker only; no usable application runtime.

---

## 15. Build and artifact provenance

Record the selected environment so deployed artifacts can be traced to the intended target.

Candidate manifest emitted by supported production adapters:

```json
{
  "tool": "build-gates",
  "schemaVersion": 1,
  "target": "E3",
  "environments": ["E0", "E1", "E2", "E3"],
  "configDigest": "sha256:<digest-of-normalized-config>",
  "sourceRevision": "<optional-git-sha>",
  "compilerVersion": "<published-version>"
}
```

Treat this as metadata, not a security attestation. A build system can include the target in an output filename, content-addressed identity, or CI artifact label, but **do not confuse a content hash with an independently authenticated signature**. Build metadata must not leak secrets or private config values. Reproducibility may favor omitting timestamps or providing them separately.

Before v1, decide whether provenance emission is default-on for production adapters or an explicitly configured plugin. At minimum, log the target clearly and expose it to the build report.

---

## 16. CLI, setup, and failure recovery

The CLI and docs should teach correct installation but not be the primary safety control.

**Suggested `doctor` checks:**

- Configuration found and valid, active target supplied.
- Supported framework/bundler version detected.
- Adapter appears in the consuming build configuration, where inspection is reliable.
- TypeScript module resolution can resolve the pseudo-module declarations.
- Potential conflicting aliases/externals detected where accessible.
- Known flagged source files can be scanned to identify imports without corresponding expected syntax (optional and heuristic).
- Output reports which guarantees were actually tested or verified.

`doctor` is supplemental; **a toolchain that forgets to run `doctor` should still fail at build time if it reaches a compile-only import without an adapter**.

CLI commands should never “fix” broken builds by creating a runtime fallback or assuming a target.

---

## 17. Developer ergonomics and linting

The compiler enforces correctness directly.

An optional ESLint rule/plugin can still add editor feedback:

- Unknown environment names when local config is accessible.
- Disallowed dynamic arguments or assignment of the imported `env` value.
- Suggestions to simplify permanently false conditions, without rewriting arbitrary behavior.
- Recommendation to avoid mixing Build Gates targets with runtime environment conditions that look similar.

Consider a future editor integration or TypeScript declaration generator for autocomplete, but do not block core/compiler progress on it. Keep rules as mirrors of compiler diagnostics, not separate sources of truth.

---

## 18. Security, correctness, and operational considerations

- Compile-time environment decisions **do not provide runtime authorization**. Do not gate secrets, access control, or server privileges solely with Build Gates.
- Disabled source may still be present in published source maps, installed dependency tarballs, or package sources even if removed from optimized JavaScript bundles. Do not promise security through code removal.
- Build target inputs are release control data; log them and validate at CI boundaries.
- Do not silently infer targets from mutable developer shell state. Explicit, reproducible build configuration is preferable.
- Handle untrusted project sources as compilation input: no eval of source expressions; AST parse rather than execute them.
- Build configuration may execute local code if offered as `.js`/`.mjs`/`.ts`; document that trust boundary.
- No telemetry or network traffic is necessary for the compiler's core behavior.
- Preserve licensing and provenance of third-party dependencies and docs.

---

## 19. Independent implementation and IP hygiene

Develop the project independently using public specifications and original
source, tests, documentation, and fixtures. Keep public examples vendor-neutral
and use generic target names such as E0–E3. Review the provenance of any material
before adding it to the repository.

---

## 20. Phased implementation roadmap

The stages below are deliberately ordered to kill existential risks early.

### Phase 0 — Independent repository and decisions

**Deliverables:** new repository; license choice; initial seed doc; workspace tooling; baseline CI; ADR process; verified/selected naming convention.

**Exit criteria:** clean independent start, deterministic install/test commands, publicly releasable skeleton with no proprietary material.

### Phase 1 — Safety/packaging proof of concept (**highest risk**)

**Deliverables:** declaration-only pseudo-module, minimal two-target transformer, positive/negative fixtures for Webpack, Rollup, esbuild, and TS type checking; results documented.

**Exit criteria:** omitted adapter reliably fails in the tested supported configurations; configured adapter builds and erases the import; missing target fails. If not, revise the fail-loud architecture *before* proceeding.

### Phase 2 — Compiler core MVP

**Deliverables:** config validation; import-binding analysis; literal predicate replacement; import elimination; TS/JSX parser; precise diagnostics; source maps; focused unit tests.

**Exit criteria:** tests cover regular, nested, aliased, unknown, dynamic, shadowed, malformed, and unsupported cases; compiler core independent of bundlers.

### Phase 3 — First production adapter(s)

**Recommendation:** choose **one** among Rollup/Vite or Webpack based on shortest reliable end-to-end path, not personal preference. Deliver an example consumer app and real built artifact.

**Exit criteria:** dev/prod/watch builds, negative-control build, cache isolation, output inspection, and docs all pass.

### Phase 4 — Ecosystem expansion

Add esbuild, the other major bundlers, Vite-specific behavior, Jest composition, and Rspack as explicit compatibility milestones. Do not mark an adapter supported until its negative fixtures pass.

### Phase 5 — Environment matrix and developer tooling

Add `validate --all-targets`, test-run orchestration, doctor, optional ESLint checks, config/type generator if useful, and artifact provenance metadata. Separate mandatory correctness from optional DX features.

### Phase 6 — Release candidate and npm publishing

Write end-user docs, compatibility matrix, migration guidance from runtime flags, known limitations, negative demo, and a full published-package consumption test. Publish an alpha/beta, solicit external trial use, then consider stable release.

### Phase 7 — Optional advanced features, informed by usage

Potential items: build-time module substitution, tree-shaking analyzer/report, generated named environment helpers, AST constant folding, Babel/SWC adapters, frameworks, region elimination with intrinsic tripwires, editor integrations, richer Boolean-expression diagnostics.

---

## 21. Concrete agent work packages and issue backlog

Start with the following ordered tickets; treat each as a bounded, testable pull request.

1. **RFC-001: Fail-loud pseudo-module experiment** — package exports/type resolution, default bundler negative tests, decision recorded.
2. **RFC-002: Environment/config semantics** — naming rules, exactly-one-target model, precedence and missing-target diagnostics.
3. **CORE-001: AST import identification** — named imports, aliases, lexical bindings, unsupported uses.
4. **CORE-002: Predicate resolution** — valid/invalid literals, complete diagnostics, truth table unit tests.
5. **CORE-003: Source editing and source maps** — eliminate import, replace calls, preserve maps and formatting.
6. **CORE-004: JSX/TSX and parser compatibility** — nested JSX, TypeScript syntax, decorator policy, parse failures.
7. **ADAPTER-001: First bundler integration** — plugin/loader, target/config loading, positive and negative build fixtures.
8. **ADAPTER-002: Watch, cache, and sourcemap integration** — config invalidation and target separation.
9. **ADAPTER-003: Second/third bundlers** — only after first adapter's safety contract is confirmed.
10. **TEST-001: Jest transform composition** — Babel/SWC coexistence, CJS/ESM modes, negative test.
11. **DX-001: CLI validations** — target validation, matrix check, doctor MVP.
12. **DX-002: Build manifest and reporting** — normalized config hash and active target.
13. **DOC-001: Consumer cookbook** — Vite, Webpack, Rollup, esbuild, side effects, dynamic imports, common errors.
14. **RELEASE-001: Published tarball integration test** — fresh consumer install, package exports, CLI, types, build.
15. **RELEASE-002: Beta publish pipeline** — tags, changelog, provenance, rollback/deprecation procedure.

**Agent operating discipline:** For each issue, record changed assumptions, automated proof, a short demo, residual limitations, and next steps. Do not silently change the API contract to simplify implementation. Prioritize tests that catch a skipped transformer.

---

## 22. End-to-end acceptance criteria for a first public beta

A first beta is ready only when:

- [ ] One repo with clean, independently developed code and basic license/contributing docs.
- [ ] A documented `env('NAME')` API with one target selected per build.
- [ ] Configured environment names and target validated by compiler, with hard errors.
- [ ] TS, TSX, JS, and JSX work in at least one supported production bundler.
- [ ] Predicate calls are statically replaced and compile-time imports removed.
- [ ] Missing build adapter provably fails for every claimed supported toolchain profile.
- [ ] Missing/incorrect target provably fails.
- [ ] Dynamic/unknown predicate calls provably fail.
- [ ] Positive and negative real-world fixture builds are run by CI.
- [ ] Source maps and cache invalidation are covered by tests.
- [ ] Tree-shaking limitations and module-side-effect semantics are documented.
- [ ] Published npm tarball works in an external fixture using a fresh install.
- [ ] A README quick start demonstrates a successful build and a deliberate missing-plugin failure.
- [ ] The supported toolchain/version matrix reflects tested evidence, not desired support.
- [ ] Release metadata identifies selected target, where enabled.

**Explicit beta blocker:** any supported default build configuration that silently leaves an `env()` call or the compile-only pseudo-module unresolved **yet emits a successful shippable artifact**.

---

## 23. Open decisions / ADR candidates

Document and resolve these in order of their impact:

| Question | Current recommendation | Decision point |
| --- | --- | --- |
| Can `types`-only package exports produce a fail-loud pseudo-module across target bundlers? | **Prototype; do not assume** | Phase 1 blocker |
| Best compiler parser/editing stack? | AST binding analysis + surgical source edits | Phase 2 |
| Single published package or modular packages? | One public package with subpaths initially | Packaging spike |
| Exact supported TypeScript module-resolution modes? | Modern `bundler`/`nodenext` first | Packaging spike |
| `.mjs` versus `.ts` user config? | `.mjs` initially | Phase 2 |
| Is target required in every dev and test invocation? | **Yes; no implicit fallback** | Core contract |
| Do we fold constant branches ourselves? | No for initial MVP; document optimizer responsibilities | Post-MVP measurement |
| Allow namespace imports or named `E3()` helpers? | Defer; named `env` import and aliases first | API evolution |
| Emit target manifest by default? | At least a clear target report; manifest if inexpensive | Before public beta |
| Need a separately installed Jest plugin? | Yes or composable wrapper if Jest supported | Adapter milestone |
| How much Rspack support? | Validate Webpack-loader reuse in real fixtures | Later adapter |
| Any return to arbitrary comment regions? | Only if intrinsic failure guarantee can be maintained | Future RFC |
| Name `build-gates` available/appropriate? | **Unverified; check before release** | Phase 0 |

---

## 24. Design principles / tradeoffs to preserve

1. **Safety beats maximal expressive power.** Losing arbitrary syntactic-region removal is acceptable to prevent silent integration failures.
2. **Do not reduce the tool to runtime feature flags.** The whole point is compile-time evaluation and optimized output.
3. **Ordinary language semantics beat custom syntax when possible.** JavaScript already gives composition, nesting, and short-circuit logic.
4. **Compilers own correctness; linters help editors.** Never shift a required validation into optional tooling.
5. **Shared core, thin adapters.** No duplicate logic for environments or predicate semantics.
6. **Measure the bundlers.** Compiler predicate replacement is not identical to module pruning.
7. **Be honest about the hard parts.** Type checking, static side effects, legacy CommonJS, virtual module resolution, and build caches need explicit treatment.
8. **The negative test is a first-class feature.** Every integration should demonstrate what happens when it is missing.
9. **Design for the engineer who reads nothing.** Defaults and integration contracts should make incorrect use hard to ship.
10. **Keep the public project cleanly independent.** Build from a public specification and fresh examples.

---

## 25. Primary documentation references from the design seed

These are **external API references**, not claims that implementation details have already been validated. Confirm supported versions again when writing adapters.

- Webpack loader API: <https://webpack.js.org/api/loaders/>
- Webpack writing a loader: <https://webpack.js.org/contribute/writing-a-loader/>
- Webpack tree shaking and side effects: <https://webpack.js.org/guides/tree-shaking/>
- Rollup plugin development: <https://rollupjs.org/plugin-development/>
- Rollup tree-shaking and `moduleSideEffects` options: <https://rollupjs.org/configuration-options/>
- esbuild plugin API: <https://esbuild.github.io/plugins/>
- esbuild tree-shaking and package side effects: <https://esbuild.github.io/api/>
- Vite plugin API: <https://vite.dev/guide/api-plugin>
- Vite 8 / Rolldown announcement: <https://vite.dev/blog/announcing-vite8>
- Rspack loader compatibility: <https://www.rspack.org/api/loader-api/>
- Jest code transformation: <https://jestjs.io/docs/code-transformation>
- TypeScript module resolution and package exports: <https://www.typescriptlang.org/docs/handbook/modules/reference.html>
- TypeScript `verbatimModuleSyntax`: <https://www.typescriptlang.org/tsconfig/verbatimModuleSyntax.html>
- Node package exports and conditions: <https://nodejs.org/api/packages.html>
- npm trusted publishing (OIDC / provenance): <https://docs.npmjs.com/trusted-publishers/>

### Publishing and supply-chain recommendation

Use npm's current **trusted publishing** workflow where feasible (OIDC from supported hosted CI rather than long-lived npm tokens); consult npm documentation for current account/package setup and any staging/publishing permissions. Add provenance, a release checklist, tests against the packed tarball, changelog/versioning, and a controlled release workflow. Do not put unverified release secrets or personal tokens into this repository.

---

## 26. Suggested README positioning (draft copy, not binding marketing claims)

> **Build Gates** — compile-time environment gates for JavaScript and TypeScript.
>
> Write ordinary Boolean conditions, compile them for a known target, and let your bundler remove code that cannot run. Build Gates makes build integration part of the contract: a missing transformer should fail your build instead of silently falling back to runtime behavior.

A good quick start should show the target/config, source import, adapter setup, output for E2/E3, and an explicit **“remove the plugin; see the build fail”** demonstration. Avoid leading with large tables of advanced compatibility claims before those claims are backed by tests.

---

## 27. Final handoff to coding agents

Build Gates uses a compile-time API with a hard source-level dependency, a
shared transform core, explicit targets, robust diagnostics, and negative-control
builds. The dependency must surface a missing adapter during compilation.

**Build the smallest end-to-end demonstration of that safety contract first.** Everything else—multiple adapters, tree-shaking optimizations, CLI conveniences, provenance, publishing—should extend that validated foundation rather than obscure it. Preserve ordinary JavaScript semantics, distinguish compile-time Boolean replacement from bundler-specific dead-code removal, and communicate the remaining limitations without euphemism.

**The success condition:** A developer can configure E0–E3, write `if (env('E3'))`, build/test each target with predictable results, and trust that simply forgetting to integrate Build Gates will not silently ship the wrong application in a supported configuration.
