import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { nodeResolve } from '@rollup/plugin-node-resolve';
import { build } from 'esbuild';
import { rollup } from 'rollup';
import webpack from 'webpack';

import fixture from './transform.cjs';

const loader = fileURLToPath(new URL('./webpack-loader.cjs', import.meta.url));

export function fixturePlugins({ root, mode, target, config }) {
  const files = [join(root, 'flags.ts'), join(root, 'index.tsx')];
  const transpiler = {
    name: 'fixture-typescript',
    transform(source, id) {
      if (files.includes(id)) return fixture.transpile(source, id);
    },
  };
  if (mode === 'omitted') return [transpiler];

  let resolution;
  return [{
    name: 'build-gates-fixture',
    buildStart() {
      resolution = fixture.resolveFixture({ root, target, config });
    },
    transform(source, id) {
      const applies = mode === 'skipped' ? id.endsWith('.feature') : files.includes(id);
      if (applies) return fixture.compileFixture(source, id, resolution);
    },
  }, transpiler];
}

export function rollupOptions(options) {
  const { root, external } = options;
  return {
    input: join(root, 'index.tsx'),
    plugins: [...fixturePlugins(options), nodeResolve()],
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
      plugins: mode === 'omitted' ? [] : [{
        name: 'build-gates-fixture',
        setup(api) {
          const resolution = fixture.resolveFixture({ root, target, config });
          api.onLoad({ filter: mode === 'configured' ? /\.[jt]sx?$/ : /\.feature$/ },
            async ({ path }) => {
              if (path !== join(root, 'flags.ts') && path !== join(root, 'index.tsx')) return;
              const source = await readFile(path, 'utf8');
              return { contents: fixture.compileFixture(source, path, resolution).code,
                loader: path.endsWith('.tsx') ? 'tsx' : 'ts' };
            });
        },
      }],
    });
  },

  async rollup(options) {
    const bundle = await rollup(rollupOptions(options));
    try {
      await bundle.write({ file: options.artifact, format: 'cjs' });
    } finally {
      await bundle.close();
    }
  },

  // Uses the packed BuildGatesPlugin; the fixture loader only transpiles TypeScript.
  async webpack({ root, artifact, mode, target, config, external, production = true }) {
    const { BuildGatesPlugin } = createRequire(join(root, 'package.json'))('build-gates/webpack');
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
