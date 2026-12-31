# What Build Gates costs at build time

The code it removes makes your bundles smaller, and nothing of Build Gates runs in
them. This page is about the time it adds to a build.

**In short:** a first build of 2,000 modules, 200 of them with `env()`, took 0.2 to
0.4 seconds longer. It compiles only the modules that name
`build-gates/compile-time`, once each. For every other module it does a text
search.

## Measurements

The time without Build Gates → with it. The app has 2,000 modules of about 40 lines,
and one in ten uses `env()`. The build without Build Gates is the same app with the
calls written as `true`. Each number is the median of seven builds.

| | First build | After an edit to a module with `env()` | After an edit to another |
| --- | --- | --- | --- |
| Webpack 5.114.4 | 1255 → 1624 ms (1.29×) | 335 → 455 ms (1.36×) | 347 → 461 ms (1.33×) |
| Rspack 2.3.7 | 157 → 504 ms (3.22×) | 142 → 164 ms (1.16×) | 99 → 130 ms (1.32×) |
| Rollup 4.71.1 | 4940 → 5217 ms (1.06×) | 2747 → 2841 ms (1.03×) | 2912 → 2805 ms (0.96×) |
| esbuild 0.28.2 | 226 → 564 ms (2.50×) | 212 → 431 ms (2.04×) | 208 → 449 ms (2.16×) |
| Vite 8.4.6 | 172 → 335 ms (1.95×) | | |

Node 24.23.0, on a 2018 laptop with an Intel Core i9-8950HK and 32 GB of memory,
December 2026.

"After an edit" is a rebuild in watch mode, or with Rollup's `cache` or esbuild's
`rebuild()`. Vite's dev server compiles a module when the browser asks for it, so
there you pay only for the modules on the page.

Read the milliseconds rather than the ratios. Rspack, esbuild and Vite do most of
their work outside JavaScript, so handing every module to any JavaScript plugin is a
large part of these small totals. A real app also has loaders, other plugins and a
minifier, which add to both sides. Rollup's times vary by more than what Build Gates
adds, so one of its results is below 1.

One module of 5 MB with `env()` took 1.6 seconds and up to 0.6 GB of memory. When the module also uses the name `env`
for something else, Build Gates has to work out which is which, and it took 4.5
seconds and 1.3 GB.
`build-gates scan` read 200 files of JavaScript of 0.5 MB each, with
their source maps, in 0.6 seconds.

## Measure it yourself

In a clone of the repository, on your machine:

```sh
npm ci
npm run bench
```

CI doesn't check the time, which depends on the machine. It checks how many modules
Build Gates parses: each one that names the specifier, once, and after an edit only
the edited one.
