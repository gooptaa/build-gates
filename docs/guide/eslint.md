# The ESLint plugin

`build-gates/eslint` shows Build Gates problems in your editor. It is optional:
the build enforces correctness on its own, and the plugin never replaces it.
It reports what the compiler would reject, and gates whose value is fixed by
the gates around them.

Supported: ESLint `^9.0.0 || ^10.0.0`, flat config. CI tests the oldest and
the newest in [compatibility](../compatibility.md). See the [example](../../examples/eslint/README.md).

```js
// eslint.config.js
import buildGates from 'build-gates/eslint';

export default [
  buildGates.configs.recommended,
];
```

The plugin finds `build-gates.config.js` (or `.mjs`, `.cjs`, or the
`build-gates` key of `package.json`) as the build does, starting from ESLint's
working directory. To name a config file instead:

```js
export default [
  buildGates.configs.recommended,
  { settings: { 'build-gates': { config: './config/build-gates.config.js' } } },
];
```

The config is loaded once per ESLint process. After changing it, restart your
editor's ESLint server.

For TypeScript, use a TypeScript parser such as `@typescript-eslint/parser`
for your `.ts` and `.tsx` files; the rules work with it.

## Rules

| Rule | Recommended | Reports |
| --- | --- | --- |
| [`build-gates/valid-gates`](#valid-gates) | error | What the compiler would reject: `BG101` to `BG104`, and config problems. |
| [`build-gates/no-unreachable-gate`](#no-unreachable-gate) | error | An `env()` call that is false in every build that can reach it. |
| [`build-gates/no-redundant-gate`](#no-redundant-gate) | warn | An `env()` call that is true in every build that can reach it. |
| [`build-gates/no-indirect-gate`](#no-indirect-gate) | off | An `env()` call whose value is passed on instead of deciding something where it is. |

### valid-gates

Compiles the file with Build Gates' own compiler and reports each of its
diagnostics where the build would: an unknown environment name (`BG102`), an
argument that is not a string literal (`BG101`), an unsupported use of `env`
(`BG103`). The messages are the build's. See [errors](errors.md).

If the config cannot be found or is invalid, the rule reports that once, on
the compile-time import, and the other two rules report nothing, since they
need the configured environments.

### no-unreachable-gate

A gate inside another can only be true in builds that reach it. Inside
`if (env('DEV'))`, only DEV builds run, so `env('PROD')` there is always false:

```js
if (env('DEV')) {
  if (env('PROD')) {
    // never in any build
  }
}
```

`build-gates/no-unreachable-gate`: `env('PROD') is always false here: this
code is built for only "DEV".`

### no-redundant-gate

The reverse: a gate that names every environment that can reach it is always
true there, and can be removed.

```js
if (env('DEV', 'QA')) {
  const trace = env('DEV', 'QA', 'STAGING') ? 'on' : 'off'; // always 'on'
}
```

A gate that names every configured environment is always true anywhere.

Both rules read a [group](config.md#groups) as its environments: with
`E3: ['E3-A', 'E3-B']`, `env('DEV')` inside `if (env('E3'))` is always false,
and `env('E3-A', 'E3-B')` there is always true.

### no-indirect-gate

Bundlers remove the other environments' code when `env()` is in the condition itself. When
its value goes through other code first, [some or all of them keep
it](semantics.md#how-gated-code-is-written). Nothing fails, and the code ships.

```js
export const isProd = env('PROD');           // reported: a Vue template would keep both sides
const features = { search: env('PROD') };    // reported
function run(on = env('PROD')) { /* … */ }   // reported: every bundler keeps the code

while (env('PROD') && more()) { /* … */ }    // reported: esbuild and Rollup keep the body

if (env('PROD')) { /* … */ }                 // fine, and so are ? : and && and ||
const title = env('PROD') ? 'New' : 'Old';   // fine: the condition is here
```

It isn't in the recommended config, because passing a value on isn't wrong when nothing
secret or large depends on it. Turn it on for your application code, and leave out tests,
where `describe.runIf(env('PROD'))` is fine:

```js
export default [
  buildGates.configs.recommended,
  { files: ['src/**'], ignores: ['**/*.test.*'], rules: { 'build-gates/no-indirect-gate': 'error' } },
];
```

It reads one call at a time, so it doesn't know what depends on the value. For proof that
code is gone, check the output with `build-gates scan --forbid`.

## What the nesting rules understand

Both nesting rules only report what they can prove. They follow `if` and
`else`, `? :`, the right side of `&&` and `||`, and conditions built from
`env()` calls with `!`, `&&`, and `||` (and TypeScript's `as`, `satisfies`,
and `!`). Any other part of a condition, such as `env('DEV') && user.isAdmin`,
counts as possibly true or false, so it narrows nothing on its own.

They do not follow early returns, assignments, or functions: in

```js
if (!env('DEV')) return;
if (env('PROD')) { /* ... */ }
```

the second gate is not reported. Code that no build reaches is reported only
at its outermost gate, not at every gate inside it.
