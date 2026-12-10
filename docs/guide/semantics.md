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
- The name must be a configured environment, matched exactly: `env('e3')` fails
  with `BG102` when the config lists `E3`.
- Use the result like any Boolean: `if`, `&&`, `||`, ternaries, and JSX
  conditions such as `{env('E3') && <NewPanel />}` all work.
- Do not pass `env` around, call it through `?.`, `.call`, or `new`, re-export
  it, or `require()` or dynamically `import()` the specifier. These fail with
  `BG103`, because the compiler could not replace every use.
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
with Webpack, Rollup, esbuild, and a Vite SSR build, for E2 and E3, and records
what each removes. The entry imports a pure module, a module with a top-level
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

| In the E2 build | Webpack | Rollup | esbuild | Vite |
| --- | --- | --- | --- | --- |
| `side effect ran` still prints | yes | yes | yes | yes |
| Unselected branch removed, minified | yes | yes | yes | yes |
| Unselected branch removed, unminified | yes | yes | **no** | yes |
| Unused pure module removed | yes | yes | yes | yes |
| Unused function of the side-effect module removed, minified | yes | yes | yes | yes |
| The same, unminified | **no** | yes | yes | yes |
| Module behind the false-branch `import()` removed | yes | yes | yes | yes |

In the E3 build, every host keeps all three modules, and Webpack, Rollup, and
Vite emit the lazy module as a separate chunk. esbuild inlines it, because code
splitting is off by default.

These are observations for the [tested versions](../compatibility.md#supported-versions)
and these settings, not promises: check your own output when size matters.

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

Do not mark a module `"sideEffects": false` just to make it disappear. That
field is a promise to the bundler that removing unused imports of the module is
safe; if the module does have side effects, the build will silently behave
differently.

## TypeScript checks every branch

TypeScript checks your source before Build Gates runs, so code behind
`env('E3')` must type-check in an E2 build too, and modules used only by E3 are
still part of the TypeScript program. `env()` is declared as
`(name: string) => boolean`. Resolve `build-gates/compile-time` with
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
| Webpack | `devtool: 'nosources-source-map'` |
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
