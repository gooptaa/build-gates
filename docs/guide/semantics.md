# What Build Gates does to your code

Build Gates is a compiler step. For one target per build, it replaces each
`env('NAME')` call with `true` or `false` and removes the import of
`build-gates/compile-time`. Everything else is your bundler's job. This page
says what each step promises, and what the supported bundlers were observed to
do with the result.

## The rules for `env()`

```js
import { env } from 'build-gates/compile-time';

if (env('E3')) startNewCheckout();
```

- Import `env` by name, optionally renamed (`import { env as gate }`), or as a
  TypeScript `type` import. Default, namespace, side-effect, and other named
  imports fail with `BG103`.
- Call it directly with one or more string literals, or template literals
  with no substitutions: `env('E3')`, `` env(`E3`) ``. Anything else fails
  with `BG101`.
- Name several environments to gate code to any of them: `env('DEV', 'QA')`
  is true in a DEV or a QA build, the same as `env('DEV') || env('QA')`.
  Environments have no order, so there is no "QA and below": list each one.
  Naming one twice fails with `BG101`.
- A name can also be one of the config's [groups](config.md#groups), which
  stands for its environments: with `E3: ['E3-A', 'E3-B']`, `env('E3')` is
  `env('E3-A', 'E3-B')`. A group and one of its own environments can be named
  together, as in `env('E3', 'E3-A')`.
- The name must be a configured environment or group, matched exactly:
  `env('e3')` fails with `BG102` when the config lists `E3`.
- Use the result like any Boolean: `if`, `&&`, `||`, ternaries, and JSX
  conditions such as `{env('E3') && <NewPanel />}` all work.
- Do not pass `env` around, call it through `?.`, `.call`, or `new`, re-export
  it, or `require()` or dynamically `import()` the specifier. These fail with
  `BG103`, because the compiler could not replace every use. A TypeScript
  type-only re-export, such as `export type { env } from
  'build-gates/compile-time'`, is fine: it is removed like the import.
- A local variable, parameter, or object key named `env` is yours and is left
  alone. TypeScript type positions, such as `typeof env`, are left for
  TypeScript to erase.

A module with any problem produces no output, and the build or test run
fails. The compiler reports every problem in the module at once, each with its
file, line, and column. See [errors](errors.md).

Every module has exactly one target per build. There is no default target: a
build without one fails with `BG001`, and the same source compiles differently
only because the build was asked for a different target.

## Three separate steps

1. **Predicate replacement — Build Gates.** `env('E3')` becomes `true` or
   `false`, and the compile-time import is removed. Build Gates does nothing
   else. In particular it does not remove branches or imports.
2. **Unreachable code — the optimizer.** A minifier removes code behind
   `if (false)` and the unselected side of `false ? a : b`.
3. **Unused modules — the bundler.** A module disappears from the output only
   when the bundler can tell that removing it changes nothing.

Step 1 is the guarantee. Steps 2 and 3 are why the output gets smaller, and
they depend on your bundler and its settings.

## What the supported bundlers do

`npm run test:optimizer` builds [one fixture](../../fixtures/consumer/optimizer/src)
with Webpack, Rspack, Rollup, esbuild, and a Vite SSR build, for E2 and E3, and
records what each removes. The entry imports a pure module, a module with a top-level
side effect, and lazily imports a third, all used only behind `env('E3')`:

```js
import { env } from 'build-gates/compile-time';
import { pureFeature } from './pure-feature.js';
import { sideEffectFeature } from './side-effect-feature.js'; // logs 'side effect ran'

if (env('E3')) {
  console.log(pureFeature());
  console.log(sideEffectFeature());
  import('./lazy-feature.js').then(({ lazyFeature }) => console.log(lazyFeature()));
}
console.log(env('E3') ? 'E3 branch' : 'other branch');
```

| In the E2 build | Webpack | Rspack | Rollup | esbuild | Vite |
| --- | --- | --- | --- | --- | --- |
| `side effect ran` still prints | yes | yes | yes | yes | yes |
| Unselected branch removed, minified | yes | yes | yes | yes | yes |
| Unselected branch removed, unminified | yes | yes | yes | **no** | yes |
| Unused pure module removed | yes | yes | yes | yes | yes |
| Unused function of the side-effect module removed, minified | yes | yes | yes | yes | yes |
| The same, unminified | **no** | **no** | yes | yes | yes |
| Module behind the false-branch `import()` removed | yes | yes | yes | yes | yes |

In the E3 build, every host keeps all three modules, and every host but
esbuild emits the lazy module as a separate chunk. esbuild inlines it, because
code splitting is off by default.

These are observations for the [tested versions](../compatibility.md#supported-versions)
and these settings, not promises: check your own output when size matters.

## How gated code is written

Whether code gated to another target leaves the bundle depends on how it is
written. `npm run test:optimizer` also builds [one module per way of writing
it](../../fixtures/consumer/optimizer/cases) with each bundler, for E2,
minified and unminified, and records whether the E3-only text (a string
that only E3 code uses) is still in the output. "Removed" means it is not.

Two results hold for every case and every bundler, and the check fails
otherwise:

- **Gated code never runs in another target.** Build Gates replaces the
  call with `false`, so no case printed its E3 text in an E2 build, whatever
  the bundler left in. This is Build Gates' guarantee.
- **The E3 build keeps and runs every case**, so each result below is about
  removal, not a case that never worked.

Whether the text is gone is the bundler's work. These are the results for
the newest [tested versions](../compatibility.md#supported-versions), and the
check fails if a bundler changes them:

<!-- removal-table:start (generated by fixtures/consumer/optimizer/check.mjs --update) -->
| In the E2 build, code gated to E3 | Webpack | Rspack | Rollup | esbuild | Vite |
| --- | --- | --- | --- | --- | --- |
| **Gate shapes** | | | | | |
| `if (env('E3')) { … }` | removed | removed | removed | minified only | removed |
| `env('E3') ? a : b` | removed | removed | removed | minified only | removed |
| `env('E3') && f()` | removed | removed | removed | removed | removed |
| `if (!env('E3')) { … } else { … }` | removed | removed | removed | minified only | removed |
| `env('E1', 'E3')` | removed | removed | removed | minified only | removed |
| `if (!env('E3')) return;` in a function | removed | removed | removed | minified only | removed |
| A gate inside a callback | removed | removed | removed | minified only | removed |
| `switch (env('E3'))` | minified only | minified only | **kept** | minified only | removed |
| `while (env('E3')) { … }`, and `for` | minified only | minified only | **kept** | **kept** | minified only |
| **The value passed through code first** | | | | | |
| `const on = env('E3'); if (on)` | removed | removed | removed | **kept** | removed |
| `export const on = env('E3')`, imported by another module | minified only | minified only | removed | minified only | removed |
| `function on() { return env('E3'); }` | minified only | minified only | removed | **kept** | minified only |
| `const features = { on: env('E3') }` | minified only | minified only | removed | **kept** | minified only |
| `function f(on = env('E3'))` | **kept** | **kept** | **kept** | **kept** | **kept** |
| **Declared outside the gate, used only inside it** | | | | | |
| A string constant | removed | removed | removed | removed | removed |
| A function | removed | removed | removed | removed | removed |
| A class | removed | removed | removed | removed | removed |
| **Imported, used only inside the gate** | | | | | |
| A function from a module with no side effects | removed | removed | removed | removed | removed |
| `import * as features` | removed | removed | removed | removed | removed |
| A function re-exported by a barrel file | removed | removed | removed | removed | removed |
| A class with a static field | removed | removed | removed | removed | removed |
| A function from a module with a top-level side effect | minified only | minified only | removed | removed | removed |
| The same, in a package with `"sideEffects": false` | removed | removed | removed | removed | removed |
| `import()` inside the gate | removed | removed | removed | removed | removed |

- The oldest supported Webpack, unminified, also keeps: `const on = env('E3'); if (on)`.
- The oldest supported Vite, minified, also keeps: `switch (env('E3'))`; `function on() { return env('E3'); }`; `const features = { on: env('E3') }`.
- The oldest supported Vite, unminified, also keeps: `switch (env('E3'))`.
<!-- removal-table:end -->

Unminified esbuild keeps empty shells such as `if (false) { console.log(message); }`,
although it drops the declarations they use. The table counts the text, so
those rows say removed.

To keep code out of a target's build:

1. **Minify production builds.** Unminified, esbuild keeps every gate's
   branch, and Webpack and Rspack keep more of the indirect forms.
2. **Call `env()` directly in the condition:** `if`, `? :`, `&&`, an early
   `return`, or several names in one call. Every bundler removes these.
3. **Do not pass the result through code first.** A function that returns
   it, an object property, or a default parameter keeps the gated code in
   some bundlers, and a default parameter keeps it in all of them. A local
   `const` keeps it with esbuild. Use `if`, not `switch`. The ESLint rule
   [`no-indirect-gate`](eslint.md#no-indirect-gate) reports these.
4. **Declarations and imports used only by gated code are removed** with the
   gate, including through barrel files and namespace imports. A module's
   top-level side effects still run in every target: see
   [static imports and side effects](#static-imports-and-side-effects). Rollup
   reads `"sideEffects": false` only through `@rollup/plugin-node-resolve`.
5. **Check the output before you publish it.** `build-gates scan dist` fails
   on a leftover compile-time import and on source maps that embed gated
   modules, and `--forbid <text>` fails on any text you name, such as a
   string only E3 code contains.

## Static imports and side effects

A static import always runs the imported module's top-level code, for every
target. In the E2 build above, `side effect ran` still prints although nothing
calls `sideEffectFeature()`. That is correct JavaScript, and Build Gates will
not change it: it never removes your imports.

To keep a module out of a target's build entirely:

- **Keep it free of top-level side effects.** Then the bundler can drop it when
  nothing reachable uses it, as every host above dropped the pure module.
- **Import it lazily behind the gate.** Every host above removed a false-branch
  `import()` and its module. The import is asynchronous, so the code that uses
  it must be too.
- **Use a separate entry point per target** when the code must load
  synchronously and cannot be made pure.

A stylesheet or an image imported at the top of a file ships in every target, even if
only a removed branch uses it. [Load it behind the gate](recipes.md#gate-a-stylesheet-an-image-or-a-font).

Do not mark a module `"sideEffects": false` just to make it disappear. That
field is a promise to the bundler that removing unused imports of the module is
safe; if the module does have side effects, the build will silently behave
differently.

## TypeScript checks every branch

TypeScript checks your source before Build Gates runs, so code behind
`env('E3')` must type-check in an E2 build too, and modules used only by E3 are
still part of the TypeScript program. `env()` takes one or more strings and
returns a `boolean`; [register your config](typescript.md#check-names-while-you-type)
to accept only its names. Resolve `build-gates/compile-time` with
`moduleResolution` set to `bundler`, `node16`, or `nodenext`;
`build-gates doctor` checks this.

## Source maps contain removed code

A source map normally embeds each original file whole, in `sourcesContent`,
and Build Gates' own map does too. The E2 bundle has no E3 branch, but its map
has the entire original file, E3 branch included, in every supported bundler.
Publishing the map publishes the code the build removed.

If code must be absent from a deployment, do not publish maps with their
sources. Keep maps private, upload them only to your error tracker, or leave
the sources out:

| Tool | Maps without sources |
| --- | --- |
| Webpack, Rspack | `devtool: 'nosources-source-map'` |
| Rollup | `output.sourcemapExcludeSources: true` |
| Vite 8.0.2 and later | `build.rollupOptions.output.sourcemapExcludeSources: true` |
| esbuild | `sourcesContent: false` |

Vite 8.0.0 and 8.0.1 do not have that option: they warn that the key is
invalid and keep the sources. Upgrade, or do not publish their maps.

A map without sources still maps the code it describes to file names, lines,
and columns, so stack traces still resolve, but the removed branch is not in
it. `build-gates scan dist` fails on a map, separate or inline, that embeds a
module that uses `env()`. The same applies to anything else the build copies from source, such as
assets a removed branch referred to: check the whole published output, not
only the bundle.

## What Build Gates cannot do

- **Gate imports, exports, or declarations.** `import` and `export` cannot
  appear inside `if`, and Build Gates does not preprocess source text. Choose
  between modules with a lazy import or separate entry points instead.
- **Protect modules your build never reaches.** A file that no entry imports
  is never compiled. `build-gates validate` compiles every module that uses
  `env()` under a directory, to find errors in files a build does not reach
  yet.
- **Survive deliberate bypasses.** Marking `build-gates/compile-time` as
  external, aliasing it to a runtime module, or mocking it in tests makes the
  build succeed without Build Gates. Do not do that. `build-gates scan dist`
  finds the import an external specifier leaves in the output. It cannot find
  an alias, which replaces the specifier with your module.
