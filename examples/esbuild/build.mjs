import { parseArgs } from 'node:util';

import * as esbuild from 'esbuild';
import { buildGates } from 'build-gates/esbuild';

// `node build.mjs --target E3` selects the target. Without it, Build Gates
// reads BUILD_GATES_TARGET, and fails the build if neither is set.
const { values } = parseArgs({
  options: {
    target: { type: 'string' },
    outfile: { type: 'string', default: 'dist/main.js' },
    watch: { type: 'boolean', default: false },
  },
});

const options = {
  entryPoints: ['src/index.js'],
  outfile: values.outfile,
  // Required: Build Gates checks every compile-time import during bundling.
  bundle: true,
  platform: 'node',
  format: 'esm',
  minify: true,
  sourcemap: true,
  logLevel: 'info',
  // Build Gates goes before plugins that load JavaScript or TypeScript files.
  plugins: [buildGates({ target: values.target })],
};

if (values.watch) {
  const context = await esbuild.context(options);
  await context.watch();
} else {
  await esbuild.build(options).catch(() => process.exit(1));
}
