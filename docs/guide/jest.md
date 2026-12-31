# Jest

```js
// jest.config.js
export default {
  transform: {
    '\\.[jt]sx?$': ['build-gates/jest', { transformer: 'babel-jest' }],
  },
};
```

`BUILD_GATES_TARGET=E3 jest` runs the tests against the code compiled for E3.
Name the transformer you would otherwise list in `transform` as `transformer`,
and its options as `transformerOptions`: Build Gates compiles the modules that
use `env()`, then hands every module to that transformer. `@swc/jest` works the
same way.

`ts-jest` works too, with `isolatedModules: true` in the `tsconfig.json` it uses.
Without that, its type checker can read a test file from disk instead of the code
Build Gates compiled, and the test fails with `Cannot find module
'build-gates/compile-time'`. Check types with `tsc --noEmit` instead. In a file
that uses `env()`, a stack trace through `ts-jest` has the right line, but its
column can be off.
