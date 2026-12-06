import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { nodeResolve } from '@rollup/plugin-node-resolve';
import { build } from 'esbuild';
import { rollup } from 'rollup';
import webpack from 'webpack';

import fixture from './transform.cjs';

const loader = fileURLToPath(new URL('./webpack-loader.cjs', import.meta.url));

// Every host uses the packed adapter from the consumer. `configured` builds
// with it, `skipped` builds with it excluding the sources, and `omitted`
// builds without it.
const adapters = root => createRequire(join(root, 'package.json'));
const skippedOptions = { exclude: () => true };

/** Transpiles the fixture's TypeScript after Build Gates, as ts-loader would. */
function transpiler(root) {
  const files = [join(root, 'flags.ts'), join(root, 'index.tsx')];
  return {
    name: 'fixture-typescript',
    transform(source, id) {
      if (files.includes(id)) return fixture.transpile(source, id);
    },
  };
}

export function rollupOptions(options) {
  const { root, mode, target, config, external } = options;
  const { buildGates } = adapters(root)('build-gates/rollup');
  const gates = mode === 'omitted' ? []
    : [buildGates({ target, config, ...(mode === 'skipped' ? skippedOptions : {}) })];
  return {
    input: join(root, 'index.tsx'),
    plugins: [...gates, transpiler(root), nodeResolve()],
    external: external ? [fixture.specifier] : undefined,
    onwarn(warning, defaultHandler) {
      // Rollup's unresolved-import fallback can emit a runtime dependency.
      if (warning.code === 'UNRESOLVED_IMPORT' && !options.allowUnresolved) {
        throw new Error(warning.message);
      }
      defaultHandler(warning);
    },
  };
}

export const bundlers = {
  async esbuild({ root, artifact, mode, target, config, external }) {
    const { buildGates } = adapters(root)('build-gates/esbuild');
    await build({
      absWorkingDir: root,
      entryPoints: ['index.tsx'],
      outfile: artifact,
      bundle: true,
      platform: 'node',
      minify: true,
      jsxFactory: 'render',
      logLevel: 'silent',
      external: external ? [fixture.specifier] : [],
      plugins: mode === 'omitted' ? []
        : [buildGates({ target, config, ...(mode === 'skipped' ? skippedOptions : {}) })],
    });
  },

  async rollup(options) {
    // Rollup's plugin discovers the config from the working directory.
    const cwd = process.cwd();
    process.chdir(options.root);
    try {
      const bundle = await rollup(rollupOptions(options));
      try {
        await bundle.write({ file: options.artifact, format: 'cjs' });
      } finally {
        await bundle.close();
      }
    } finally {
      process.chdir(cwd);
    }
  },

  async webpack({ root, artifact, mode, target, config, external, production = true }) {
    const { BuildGatesPlugin } = adapters(root)('build-gates/webpack');
    const skipped = mode === 'skipped' ? { test: /\.feature$/ } : {};
    const compiler = webpack({
      context: root,
      entry: './index.tsx',
      target: 'node',
      mode: production ? 'production' : 'development',
      devtool: false,
      output: { path: root, filename: artifact.slice(root.length + 1) },
      externals: external ? { [fixture.specifier]: `commonjs ${fixture.specifier}` } : undefined,
      module: { rules: [{ test: /\.tsx?$/, loader }] },
      plugins: mode === 'omitted' ? [] : [new BuildGatesPlugin({ target, config, ...skipped })],
    });
    try {
      await new Promise((resolve, reject) => {
        compiler.run((error, stats) => {
          if (error) reject(error);
          else if (stats.hasErrors()) reject(new Error(stats.toString({ all: false, errors: true })));
          else resolve();
        });
      });
    } finally {
      await new Promise((resolve, reject) => compiler.close(error => {
        if (error) reject(error);
        else resolve();
      }));
    }
  },
};
