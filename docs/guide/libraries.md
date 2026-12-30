# Sharing gated libraries

How one team publishes a library that uses `env()`, and others use it. The
library is published with its `env()` calls in place, and each app compiles them
for its own target.

## Agree on the names

A library that says `env('QA')` compiles only in apps whose config has `QA`, as
an environment or a group. In any other app the build fails with `BG102`. That is
deliberate: the library and the app disagree about what the environments are, and
there is no setting that maps one name to another.

Put the names in a package that every app and library uses:

```js
// @acme/gates/index.js
export const environments = ['dev', 'qa', 'staging', 'prod'];
export const groups = { PRERELEASE: ['dev', 'qa', 'staging'] };
```

```js
// build-gates.config.js, in each app and library
import { defineConfig } from 'build-gates/config';
import { environments, groups } from '@acme/gates';

export default defineConfig({ environments, groups });
```

An app that needs a group of its own adds it:
`groups: { ...groups, BETA: ['qa'] }`. Adding a name to the package is safe.
Removing or renaming one breaks every library that still uses it.

## Publish a library

- **Leave the `env()` calls in.** Publish the source, or output from a compiler
  that keeps the `build-gates/compile-time` import, such as `tsc`. Don't add a Build
  Gates plugin to the library's build: that fixes its code to one target
  ([compile libraries in the app](setup.md#monorepos-and-task-runner-caches)).
  If you bundle the library, mark `build-gates/compile-time` external.
- **Publish `.js`, or a syntax the apps already compile in `node_modules`.** Build
  Gates replaces the calls and leaves TypeScript and JSX to the next tool.
- **Add `build-gates` to `peerDependencies`,** so that TypeScript finds the types
  and the app chooses the version. For your own tests, add it to
  `devDependencies` too.
- **List the names you use in the README.** An app needs them in its config, and a
  release that uses a new one breaks apps that don't have it. Treat that as a
  breaking change.
- **Test every target:** `npx build-gates validate --all-targets src`, and
  `npx build-gates test --all-targets -- npm test`.

## Use one in an app

Build Gates skips `node_modules`, so name the packages it should compile:

```js
buildGates({ packages: ['@acme/ui', '@acme/checkout'] })
```

The option is the same for every bundler plugin, and works with npm's and pnpm's
layouts. Give each package's full name; patterns aren't accepted. A package's own
dependencies aren't included, so name those that use `env()` too. Without it, the
build fails, because `build-gates/compile-time` can't be resolved, or, for a package
that a server build leaves to Node, the import fails when Node loads it. It replaces the
default of `exclude`, so the two can't be combined.

A workspace package linked from outside `node_modules` needs no option.

- **Vite and Vitest:** the plugin also adds the packages to `optimizeDeps.exclude`
  and `ssr.noExternal`. Otherwise Vite would bundle them ahead of time, or leave
  them to Node, without compiling them.
- **Jest** has its own setting for what it transforms. For `@acme/ui`, with npm or
  pnpm: `transformIgnorePatterns: ['/node_modules/(?!(\\.pnpm|@acme/ui)/)']`. Use a
  `babel.config.js`, not a `.babelrc`, which Babel doesn't apply to installed
  packages.

Check a new version of a library against your config before you build with it:

```sh
npx build-gates validate --all-targets node_modules/@acme/ui
```
