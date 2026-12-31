# TypeScript

`build-gates/compile-time` ships its own types. Use `moduleResolution`
`bundler`, `node16`, or `nodenext` so TypeScript can resolve it. TypeScript 6
and 7 are tested.

`build-gates doctor` checks the resolution with your project's TypeScript. On
TypeScript 7, which has no JavaScript API, it runs your `tsc` instead. If a
source already imports `build-gates/compile-time`, the check is as strong as
on TypeScript 6. If not, doctor can only read `moduleResolution` from the
config, and says so.

## Check names while you type

The build rejects a name that isn't in the config. To have TypeScript reject it
too, and complete the names in your editor, register the config in a `.ts` file
that your `tsconfig.json` includes, such as `src/build-gates.ts`:

```ts
import type config from '../build-gates.config.js';

declare module 'build-gates/compile-time' {
  interface Register { config: typeof config }
}
```

`env('E33')` is then a type error. Environments and groups are both accepted.
Nothing needs to import the file, and it adds nothing to the build.

- The config must use `defineConfig`, which keeps the names. Without it, `env()`
  still takes any string.
- TypeScript reads a JavaScript config only with `allowJs`. Without it the import
  fails with `TS7016`. If you can't turn it on, because `tsc` writes your output
  and would write the config too, or because the config is in `package.json`,
  list the names instead, and keep them the same as the config's. The build
  still checks each name against the config itself:

  ```ts
  export {};

  declare module 'build-gates/compile-time' {
    interface Register { config: { environments: ['E2', 'E3'] } }
  }
  ```

- A TypeScript program has one set of names. When one program covers several
  apps, or a library that they compile, give each config a property
  (`interface Register { shop: typeof shop; admin: typeof admin }`). `env()` then
  accepts the names of all of them, and each app's build rejects those that
  aren't its own.
