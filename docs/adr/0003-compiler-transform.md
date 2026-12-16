# ADR 0003 — Compile predicates with binding analysis and targeted edits

**Status:** Accepted for the compiler MVP (CORE-001 to CORE-003). Implemented in
`packages/core/src/compile.js` and exercised by the packed-consumer fixture.
[ADR 0013](0013-environment-groups.md) adds group names to `env()`.

## Context

Every host runs the same compiler, so a predicate must have one meaning
everywhere. The compiler must find the `env` binding imported from
`build-gates/compile-time` (not any identifier named `env`), replace each valid
call with a Boolean literal, remove the import, and reject every other use.
Output must keep the author's formatting and come with an accurate source map
so hosts can chain it with their own maps.

## Decision

### Parser and editing stack

Parse with `@babel/parser` 8 and resolve bindings with `@babel/traverse` 8.
Apply edits with `magic-string` and generate a high-resolution map from those
edits. The compiler never regenerates code from the AST, so untouched text and
comments are byte-identical. All three are exact-pinned MIT packages with no
host dependencies.

`transform(source, { filename, resolution, sourceMap })` returns
`{ code, map }`, or `null` when the source never contains the text
`build-gates/compile-time`. That check skips parsing for most modules.
`resolution` is the result of `resolveBuildGates` (ADR 0002).

| Extension | Syntax |
| --- | --- |
| `.js`, `.jsx`, `.mjs`, `.cjs` | JavaScript and JSX, with standard or legacy decorators |
| `.ts`, `.mts`, `.cts` | TypeScript, with legacy or standard decorators |
| `.tsx` | TypeScript and JSX, with legacy or standard decorators |

Other extensions fail with `BG104` if they mention the specifier. Modules are
parsed as ES modules when they use `import` or `export`, and as scripts
otherwise.

*Amended for issue #70.* The compiler parses the syntax the hosts build:

- **Decorators.** Babel cannot enable legacy and standard decorators together,
  and each rejects a form the other accepts: legacy rejects `accessor`
  fields, and standard rejects parameter decorators, which NestJS and Angular
  use. A module is parsed with one, then the other: legacy first for
  TypeScript, where `experimentalDecorators` is common, and standard
  decorators with auto-accessors first for JavaScript. A parse error names
  the first.
- **Import attributes in the older `assert` form.** Babel 8 parses only
  `with`. The compiler parses a copy in which each `assert {` after an import
  or re-export's specifier is written `with   {`, the same length, so every
  position matches the source the edits apply to.
- **A module that mentions the specifier only outside a string**, such as in
  a comment, is left to the host when it does not parse: an import, re-export
  or `require` names the specifier as a quoted string, so the module cannot
  use it. `referencesCompileTime` does not count it either. A module that
  quotes the specifier and does not parse still fails with `BG104`.

### Semantics

- **Import:** only named imports of `env`, including aliases and TypeScript
  `type` imports, are accepted. Every import declaration from the specifier is
  replaced with an empty statement (`;`) after a successful transform, so
  automatic semicolon insertion cannot join the statements around it. If no
  other value import or export remains, the first becomes `export {};`
  instead, so the module stays an ES module: hosts that infer the module type,
  such as Webpack without `"type": "module"`, otherwise run it in sloppy mode,
  and TypeScript treats its top-level names as global. Default, namespace,
  unknown-name, and side-effect imports fail.
- **Calls:** `env('NAME')` with one string literal, or a template literal
  without substitutions, becomes `true` when `NAME` is the target and `false`
  otherwise. `env('A', 'B', ...)` with several such literals becomes `true`
  when any of them is the target (issue #18): it is shorthand for
  `env('A') || env('B')`, so names stay unordered. Every name must be a
  configured environment, and naming one twice fails. Escapes are compared by
  value, so `'E\u0033'` is `E3`.
  The literal is padded with a space when an adjacent character could join it
  into one token, as in `env('E3')in obj`.
- **References:** references are resolved through lexical scope. Shadowing
  declarations, object keys, member names, and unrelated `env` identifiers are
  untouched. References in TypeScript type positions are erased by later
  compilation and left alone. Any other value reference fails, including
  optional calls, `new`, `.call`, member access, passing `env` as a value,
  re-exporting it, using it as a JSX element, or assigning to it.
- **Other module forms:** re-exports, `export *`, dynamic `import()`, a global
  `require()`, and TypeScript `import x = require()` of the specifier fail.
  *Amended for issue #71:* a TypeScript type-only re-export, `export type {
  env } from`, `export type * from`, or `export { type env } from` with only
  type specifiers, is accepted and removed like an import. It has no run-time
  meaning, but left to the host, `export { type env } from` survives as
  `export {} from` under `verbatimModuleSyntax` and in esbuild, which loads
  the specifier.
  A `require` bound in the module is user code and is left alone.
- **Folding:** the compiler does not fold branches. Dead-code removal remains
  the optimizer's job.

Babel's binding tracking omits some TypeScript type-position references. The
compiler also resolves each referenced identifier in the module to its binding
and checks the union. Tests found no value-position reference that Babel
misses. The second walk is a safeguard.

*Amended for issue #72.* Cost is proportional to what a module uses:

- A module whose syntax tree has no import, export, `import()`, `require()`
  or import-equals naming the specifier, such as one that only mentions it in
  a comment or a string, returns `null` after the parse. A plain walk of the
  tree, without the scopes a Babel traversal builds, decides this. There is no
  traversal and no source map, and the host builds the module as written.
- One traversal collects the references of every imported name and the other
  module forms. A traversal per name made a module with many aliases cost
  quadratically, and every name cost a pass over the whole module.
- The parser recurses once per level of nesting. A module nested deeper than
  the call stack allows, around 500 conditional expressions with Node's
  default stack, fails with a `BG104` that says so, instead of reporting a
  syntax error in code the host builds.

*Amended for issue #65.* Every adapter, `validate`, `scan`'s source check and
the ESLint rule skip a module that does not mention the specifier, before
parsing it. That check, `mentionsSpecifier`, also accepts the specifier
spelled with the escapes a string literal cooks to it: `\x2d`, `\u002d`,
`\u{2d}`, an identity escape such as `\-`, and line continuations. Before,
it searched for the plain text only, so `validate` did not count a module
importing `'build\u002dgates/compile-time'`, while every host built it as
that specifier and failed.

### Diagnostics

The compiler reports every problem in a module, in source order, as one
`BuildGatesError` with a `diagnostics` array. The error's own code and
position are those of the first problem. Lines and columns are 1-based. A
module with any problem produces no output.

| Code | Meaning |
| --- | --- |
| `BG101` | `env()` has no arguments, a non-literal argument, or the same name twice. |
| `BG102` | The literal is not a configured environment. |
| `BG103` | Any unsupported use of the compile-time import or specifier. |
| `BG104` | The module could not be parsed, or its extension is unsupported. |
| `BG201` | Internal invariant: the output still imports the specifier. |

`BG201` re-parses output that still contains the specifier text and fails if
an import, re-export, `require`, or dynamic import of it remains. It indicates
a compiler bug, not a user error.

## Alternatives considered

- **TypeScript compiler API.** Parses TS and JSX, but its binding resolution
  needs a program or checker per file, and its printer reformats output.
- **oxc or SWC.** Faster, but they ship native binaries per platform and their
  JavaScript scope APIs are less established.
- **AST regeneration with `@babel/generator`.** Simpler edits, but output loses
  formatting and needs map composition for every change.

## Consequences

- A specifier written with escape sequences bypasses the text check and is not
  transformed. The host then fails to resolve it (ADR 0001).
- Hosts pass `filename` with its real extension. A host that renames modules
  (for example a virtual `.vue` script block) needs an adapter-level mapping.
- Parser upgrades can change accepted syntax. Pin versions and include the
  core version in cache keys, as ADR 0002 does.
- Adapters must chain the returned map with any preceding or following
  transform in their host.

See the [compatibility record](../compatibility.md) for the fixture evidence.
