# Next.js

Next.js 16 works with Webpack, **not with Turbopack**, its default. Turbopack has no
plugins, and Build Gates needs one to key caches by environment and to check what gets
bundled. Without `--webpack`, a build that uses `env()` fails.

On Windows, `next build --webpack` without the plugin can fail with only `Build failed
because of webpack errors`. If you see that, check that the config adds the plugin.

```js
// next.config.mjs
import { BuildGatesPlugin } from 'build-gates/webpack';

const target = process.env.BUILD_GATES_TARGET;

export default {
  distDir: target ? `.next/${target}` : '.next',
  webpack(config) {
    config.plugins.push(new BuildGatesPlugin());
    return config;
  },
};
```

```sh
BUILD_GATES_TARGET=qa npx next build --webpack
BUILD_GATES_TARGET=qa npx next start
```

`env()` works in server and client components, routes, the `pages` directory, the edge
runtime and `proxy.ts`, and with `next dev --webpack`. See the
[example](../../examples/nextjs/README.md).

**Give each environment its own `distDir`,** as above, and set `BUILD_GATES_TARGET` for
`next start` too, so that it finds the build. Next.js keeps the results of `fetch` and
`unstable_cache` in `cache` under that directory, and reuses them in the next build. In
one shared directory, a `prod` build can ship **data that `qa` code computed**, and
neither the build nor `build-gates scan` can tell. If your host needs `.next`, or your CI
restores `.next/cache`, use a separate cache for each environment.

To check a build, pass its whole directory:
`npx build-gates scan .next/qa --target qa --allow-map-sources`. Next.js runs three
compilers, for the browser, Node.js and the edge runtime, and each one writes its own
`build-gates.json`. `--allow-map-sources` is for the source maps of edge code, which
stay on the server.
