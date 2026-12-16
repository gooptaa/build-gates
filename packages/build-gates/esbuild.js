import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, extname, resolve } from 'node:path';

import {
  BuildGatesError, COMPILE_TIME_SPECIFIER, codes, createManifest, mentionsSpecifier, serializeManifest, transform,
} from '#core';

import { PLUGIN, createSession, duplicatePlugins, manifestCollision, parseOptions } from './plugin-core.js';

const loaders = {
  '.js': 'js', '.mjs': 'js', '.cjs': 'js', '.jsx': 'jsx',
  '.ts': 'ts', '.mts': 'ts', '.cts': 'ts', '.tsx': 'tsx',
};
// esbuild filters are Go regular expressions; include and exclude refine them.
const sourceFilter = /\.[cm]?[jt]sx?$/;
const specifierFilter = /^build-gates\/compile-time$/;
const resolvingEntry = Symbol('build-gates entry resolution');

/** Convert a Build Gates error to esbuild messages, one per diagnostic. */
function toMessages(error) {
  if (!(error instanceof BuildGatesError)) return [{ text: String(error?.message ?? error), detail: error }];
  return error.diagnostics.map((item, index) => ({
    text: `[${item.code}] Build Gates: ${item.message}`,
    location: item.file
      ? { file: item.file, line: item.line ?? 0, column: Math.max((item.column ?? 1) - 1, 0) }
      : null,
    notes: index === 0 && error.hint ? [{ text: error.hint }] : [],
    detail: error,
  }));
}

function inlineMap(map) {
  return `\n//# sourceMappingURL=data:application/json;base64,${Buffer.from(JSON.stringify(map)).toString('base64')}`;
}

/**
 * esbuild integration for Build Gates. Place it before plugins that load
 * JavaScript or TypeScript files, and build with `bundle: true`.
 *
 * @param {{ target?: string, config?: string, include?: unknown, exclude?: unknown }} [options]
 */
export function buildGates(options = {}) {
  const { target, config, include, exclude, manifest } = parseOptions(options);
  const { context, refresh, getState } = createSession({ target, config });
  // The config and the files it imports (issue #67).
  const watchFiles = () => [...(getState().files ?? [])];

  return {
    name: 'build-gates',
    [PLUGIN]: true,
    setup(build) {
      context.cwd = build.initialOptions.absWorkingDir ?? process.cwd();
      const duplicate = duplicatePlugins('esbuild', build.initialOptions.plugins);
      const { outdir, outfile } = build.initialOptions;
      const outputDir = () => {
        const dir = outdir ?? (outfile && dirname(outfile));
        return dir && resolve(context.cwd, dir);
      };

      // Every build and rebuild reads the current config. Errors here fail the
      // build before esbuild writes any output.
      build.onStart(async () => {
        if (duplicate) return { errors: toMessages(duplicate) };
        if (build.initialOptions.bundle !== true) {
          return { errors: toMessages(new BuildGatesError(codes.CONFLICTING_INTEGRATION,
            'the esbuild plugin requires bundle: true, so that every compile-time import is checked.')) };
        }
        if (manifest && !outputDir()) {
          return { errors: toMessages(new BuildGatesError(codes.CONFLICTING_INTEGRATION,
            'the manifest option needs an outdir or outfile to write the manifest next to.')) };
        }
        await refresh();
        const { error, resolution } = getState();
        if (error) return { errors: toMessages(error) };
        // A target source that named another target (BG007).
        const [warning] = resolution.warnings;
        if (!warning) return undefined;
        const [text, ...hint] = warning.split('\n');
        return { warnings: [{ text, notes: hint.map(line => ({ text: line })) }] };
      });

      // The metafile lists the outputs, so the manifest cannot replace one.
      // Remove it from the result again if only the manifest asked for it.
      const addedMetafile = Boolean(manifest) && !build.initialOptions.metafile;
      if (addedMetafile) build.initialOptions.metafile = true;

      // With the manifest option, name the target next to the output of a
      // build that succeeded: on disk, or in outputFiles with write: false.
      build.onEnd(async result => {
        const outputs = result.metafile ? Object.keys(result.metafile.outputs) : [];
        if (addedMetafile) delete result.metafile;
        const { resolution } = getState();
        if (!manifest || !resolution || result.errors.length > 0) return undefined;
        const path = resolve(outputDir(), manifest.fileName);
        const taken = new Set([
          ...outputs.map(output => resolve(context.cwd, output)),
          ...(result.outputFiles ?? []).map(file => file.path),
        ]);
        if (taken.has(path)) return { errors: toMessages(manifestCollision(manifest.fileName)) };
        const text = serializeManifest(createManifest(resolution, { ...manifest, cwd: context.cwd }));
        if (build.initialOptions.write === false) {
          result.outputFiles?.push({ path, contents: new TextEncoder().encode(text), hash: '', text });
          return undefined;
        }
        try {
          await mkdir(dirname(path), { recursive: true });
          await writeFile(path, text);
        } catch (writeError) {
          return { errors: [{ text: `Build Gates: could not write the manifest: ${writeError.message}` }] };
        }
        return undefined;
      });

      // Watch the config in every build, including builds without a Build
      // Gates module, so that editing it rebuilds. esbuild only keeps watch
      // files from a result with a path, so resolve the entry point through
      // the other plugins and esbuild, then add the config to the result.
      build.onResolve({ filter: /.*/ }, async args => {
        if (args.kind !== 'entry-point' || args.pluginData === resolvingEntry) return undefined;
        const result = await build.resolve(args.path, {
          kind: args.kind, importer: args.importer, namespace: args.namespace,
          resolveDir: args.resolveDir, with: args.with, pluginData: resolvingEntry,
        });
        if (result.errors.length > 0) return { errors: result.errors, warnings: result.warnings };
        return {
          path: result.path, namespace: result.namespace, external: result.external,
          sideEffects: result.sideEffects, suffix: result.suffix, pluginData: result.pluginData,
          warnings: result.warnings, watchDirs: result.watchDirs,
          watchFiles: [...(result.watchFiles ?? []), ...watchFiles()],
        };
      });

      // A compile-time import that reaches resolution came from a file Build
      // Gates did not load: excluded, or loaded first by another plugin.
      build.onResolve({ filter: specifierFilter }, ({ importer }) => ({
        errors: toMessages(new BuildGatesError(codes.CONFLICTING_INTEGRATION,
          `${COMPILE_TIME_SPECIFIER} reached module resolution, so the importing module was not ` +
          'compiled by Build Gates. Check the include and exclude options, and place buildGates() ' +
          'before plugins that load the same files.', { file: importer })),
      }));

      build.onLoad({ filter: sourceFilter, namespace: 'file' }, async ({ path }) => {
        if (!include(path) || exclude(path)) return undefined;
        const source = await readFile(path, 'utf8');
        // Leave every other file to esbuild and later plugins.
        if (!mentionsSpecifier(source)) return undefined;

        // onStart resolved the config for this build.
        const { error, resolution } = getState();
        if (error) return { errors: toMessages(error), watchFiles: watchFiles() };
        try {
          const result = transform(source, { filename: path, resolution });
          // null: a module that only mentions the specifier and that Build
          // Gates cannot parse is esbuild's to load (#70).
          if (!result) return undefined;
          return {
            contents: result.code + (result.map ? inlineMap(result.map) : ''),
            loader: loaders[extname(path).toLowerCase()],
            watchFiles: watchFiles(),
          };
        } catch (compileError) {
          return { errors: toMessages(compileError), watchFiles: watchFiles() };
        }
      });
    },
  };
}
