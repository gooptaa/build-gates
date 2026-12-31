# The config

```js
// build-gates.config.js
import { defineConfig } from 'build-gates/config';

export default defineConfig({ environments: ['E0', 'E1', 'E2', 'E3'] });
```

`environments` lists every name `env()` may test, compared exactly: `prod` and
`PROD` are different names. Build Gates finds the config by looking in the
working directory and then each parent, the first `build-gates.config.js`,
`.mjs`, `.cjs`, or a `"build-gates"` key in `package.json`. Pass `config` to
the plugin, or `--config` to the CLI, to name the file instead.

The config is code that runs during the build. It is loaded synchronously, so
an ES module config cannot use top-level `await`.

Watch sessions and dev servers reload the config when it, or a local file it
imports or requires, changes, and rebuild with the new values. Files under
`node_modules`, files the config reads some other way, such as with
`readFileSync`, and environment variables it reads aren't watched: after
changing one, restart. The config is evaluated again only when it or a file
it loaded changes.

## Groups

When related targets come in families, name each family once in `groups`
instead of repeating its list in every `env()` call:

```js
export default defineConfig({
  environments: ['DEV', 'QA', 'E3-A', 'E3-B'],
  groups: { E3: ['E3-A', 'E3-B'], TEST: ['DEV', 'QA'] },
});
```

`env('E3')` is then true in E3-A and E3-B builds, and `env('E3', 'DEV')` in
those and DEV. Each group lists one or more environments; a group cannot list
another group, and its name cannot also be an environment's. A group is not a
target: a build is still for exactly one environment, and `--target E3` fails
with `BG002`. With `defineConfig`, TypeScript flags a group member that is not
in `environments` while you type.

Editing a group changes what modules compile to without changing the target,
so it invalidates the same caches as any config edit, and the
[build manifest](manifest.md) records the groups.
[examples/groups](../../examples/groups/README.md) builds this config with
Webpack.
