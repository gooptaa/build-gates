# Moving to Build Gates, and everyday recipes

Not sure that Build Gates fits? Read [when to use it](choosing.md) first. These
recipes assume it is [set up](setup.md) for your build tool.

`npm run test:recipes` builds the code on this page.

## From `DefinePlugin` or `process.env`

Before, a constant decides, and a build that doesn't define it still succeeds:

```js
// Before
if (process.env.APP_ENV === 'prod') startCheckout();
if (process.env.APP_ENV !== 'prod') showDebugPanel();
```

List the values the variable can have:

```js
// build-gates.config.js
import { defineConfig } from 'build-gates/config';

export default defineConfig({ environments: ['dev', 'qa', 'prod'] });
```

Then replace each comparison with `env()`, and `!==` with `!env()`:

```js
// src/app.js
import { env } from 'build-gates/compile-time';
import { showDebugPanel, startCheckout } from './features.js';

if (env('prod')) startCheckout();
if (!env('prod')) showDebugPanel();
```

Check each `!==` as you go. If `APP_ENV` was sometimes unset, that code ran there
too, and now every build has to name its target.

Leave `process.env.NODE_ENV` alone. Libraries read it, and it says whether a build is
optimized, not where it goes.

### Keep both while you move

You don't have to change every file at once. Set the old constant and the target
from the same variable, so that they can't disagree:

```js
// webpack.config.js
import { BuildGatesPlugin } from 'build-gates/webpack';
import webpack from 'webpack';

const target = process.env.BUILD_GATES_TARGET;

export default {
  mode: 'production',
  entry: './src/index.js',
  plugins: [
    new BuildGatesPlugin({ target }),
    new webpack.DefinePlugin({ 'process.env.APP_ENV': JSON.stringify(target) }),
  ],
};
```

```js
// src/index.js
import { env } from 'build-gates/compile-time';
import './app.js';

if (env('prod')) console.log('new gate');
if (process.env.APP_ENV === 'prod') console.log('old gate');
```

Move one file at a time. When a search for `APP_ENV` finds only the config, remove
the `DefinePlugin` entry.

## From `import.meta.env.MODE` in Vite

If you build with `vite build --mode qa`, pass Vite's mode as the target and keep your
commands:

```js
// vite.config.js
import { buildGates } from 'build-gates/vite';
import { defineConfig } from 'vite';

export default defineConfig(({ mode }) => ({
  // Vitest's mode is "test": it takes the target from BUILD_GATES_TARGET.
  plugins: [buildGates({ target: mode === 'test' ? undefined : mode })],
}));
```

`import.meta.env.MODE === 'qa'` becomes `env('qa')`. Without `--mode`, Vite's mode is
`production` for a build and `development` for the server. Either name your
environments that way, or keep passing `--mode`: a mode that isn't in your config
fails with `BG002`.

Keep `import.meta.env.DEV` and `import.meta.env.PROD` for what they say: whether this is
the dev server or a build.

## From ordered checks such as "QA and below"

Environments have no order, so a comparison such as `level <= QA` has no direct
equivalent. Name the set, as a [group](config.md#groups):

```js
// ordered/build-gates.config.js
import { defineConfig } from 'build-gates/config';

export default defineConfig({
  environments: ['dev', 'qa', 'prod'],
  groups: { internal: ['dev', 'qa'] },
});
```

`env('internal')` is then true in dev and QA builds. When you add an environment,
decide in the config whether it belongs to the group. No comparison in the code
decides for you.

## Gate a page or a route

Import the page lazily, behind the gate. The page, everything only it imports, and
its styles and images are then in no other target's build:

```js
// src/routes.js
import { env } from 'build-gates/compile-time';

export const routes = [
  { path: '/', load: () => import('./home.js') },
  ...(env('dev', 'qa') ? [{ path: '/reports', load: () => import('./reports.js') }] : []),
];
```

The same works with React's `lazy`: `env('qa') ? lazy(() => import('./Reports.jsx')) : null`.

## Gate a component

Use the gate as the condition:

```jsx
// src/Checkout.jsx
import { env } from 'build-gates/compile-time';
import { ClassicForm } from './ClassicForm.jsx';
import { NewForm } from './NewForm.jsx';

export const Checkout = () => (env('qa') ? <NewForm /> : <ClassicForm />);
```

A minified production build for `prod` has no `NewForm`, as long as its module does
nothing when it is imported. [What bundlers remove](semantics.md#how-gated-code-is-written)
lists the forms that work with each bundler.

## Gate a stylesheet, an image or a font

Load the file behind the gate, or from a module that you load behind the gate:

```js
// src/theme.js
import { env } from 'build-gates/compile-time';

if (env('qa')) import('./new-theme.css');
```

Don't import it at the top of the file. A bundler puts a stylesheet or an image that
is imported there in the output of every target, even if only gated code uses it.
Vite does the same with `new URL('./new-logo.svg', import.meta.url)` behind a gate.

## Test every target

A test file is compiled for the target too, so it can use `env()` to say what it
expects:

```js
// src/routes.test.js
import { env } from 'build-gates/compile-time';
import { describe, expect, it } from 'vitest';
import { routes } from './routes.js';

it('has the reports page only in dev and QA', () => {
  expect(routes.some(({ path }) => path === '/reports')).toBe(env('dev', 'qa'));
});

describe.runIf(env('prod'))('in production', () => {
  it('has only the home page', () => expect(routes).toHaveLength(1));
});
```

Run it once for each environment:

```sh
npx build-gates test --all-targets -- vitest run
```

In Jest, write `(env('prod') ? describe : describe.skip)('in production', …)`.

One run tests one target. There is no way to switch targets inside a run, and a mock of
`build-gates/compile-time` would test code that you never ship.
