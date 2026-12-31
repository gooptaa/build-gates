import { writeFileSync } from 'node:fs';
import { mkdir, readFile } from 'node:fs/promises';
import { dirname, extname, isAbsolute, relative, resolve, sep } from 'node:path';

import {
  BuildGatesError, COMPILE_TIME_SPECIFIER, beginOutputs, codes, combineOutputs, settleOutputs, createManifest, createProvenanceCheck, mentionsSpecifier, mentionsStamp,
  serializeManifest, targetStamp, transform, unsupportedFileReason,
} from '#core';

import { PLUGIN, createSession, duplicatePlugins, manifestCollision, parseOptions, packageReason } from './plugin-core.js';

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
  // Whether this build compiled a module, for the manifest's stamp (ADR 0016).
  /** The files this build compiled, or that another build compiled for the same target: absolute paths. */
  const compiledFiles = new Set();
  // The files this build has read that hold no stamp, so that the check at the end
  // doesn't read them again (issue #159).
  const unstamped = new Set();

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
      let began;
      build.onStart(async () => {
        began = beginOutputs(manifest && outputDir() ? resolve(outputDir(), manifest.fileName) : undefined);
        if (duplicate) return { errors: toMessages(duplicate) };
        if (build.initialOptions.bundle !== true) {
          return { errors: toMessages(new BuildGatesError(codes.CONFLICTING_INTEGRATION,
            'the esbuild plugin requires bundle: true, so that every compile-time import is checked.')) };
        }
        // The manifest is on by default; only an explicit option needs a place.
        if (manifest && !manifest.implicit && !outputDir()) {
          return { errors: toMessages(new BuildGatesError(codes.CONFLICTING_INTEGRATION,
            'the manifest option needs an outdir or outfile to write the manifest next to.')) };
        }
        compiledFiles.clear();
        unstamped.clear();
        await refresh();
        const { error, resolution } = getState();
        if (error) return { errors: toMessages(error) };
        // A target source that named another target (BG007).
        const [warning] = resolution.warnings;
        if (!warning) return undefined;
        const [text, ...hint] = warning.split('\n');
        return { warnings: [{ text, notes: hint.map(line => ({ text: line })) }] };
      });

      // The metafile lists the inputs, for the provenance check, and the
      // outputs, so the manifest cannot replace one. Remove it from the
      // result again if only Build Gates asked for it.
      const addedMetafile = !build.initialOptions.metafile;
      if (addedMetafile) build.initialOptions.metafile = true;

      build.onEnd(async result => {
        const inputs = result.metafile ? Object.keys(result.metafile.inputs) : [];
        // JavaScript outputs, whatever their extension: esbuild lists exports
        // for those and for their source maps, each named after its output.
        const metaOutputs = result.metafile?.outputs ?? {};
        const allOutputs = Object.keys(metaOutputs);
        const outputs = allOutputs
          .filter(output => metaOutputs[output].exports && !(output.endsWith('.map') && output.slice(0, -4) in metaOutputs));
        if (addedMetafile) delete result.metafile;
        const { resolution } = getState();
        if (!resolution || result.errors.length > 0) return undefined;

        // Every file the build bundled, its own and node_modules alike: fail
        // on one compiled ahead of time for another target or config (ADR
        // 0016). esbuild has written its outputs by now. The inputs are paths
        // relative to the working directory, or namespace-prefixed.
        const check = createProvenanceCheck(resolution);
        const mismatched = [];
        for (const input of inputs) {
          if (/^[\w-]+:/.test(input) && !isAbsolute(input)) continue;
          const file = resolve(context.cwd, input);
          let code = '';
          try {
            if (!unstamped.has(file)) code = await readFile(file, 'utf8');
          } catch {
            continue;
          }
          const found = check(file, code);
          // A module compiled for this target elsewhere: record the stamp, so
          // the provenance survives this bundle.
          if (found === 'own') compiledFiles.add(file);
          else if (found) mismatched.push(...toMessages(found));
        }
        if (mismatched.length > 0) return { errors: mismatched };

        // Name the target next to the output of a build that succeeded: on
        // disk, or in outputFiles with write: false. The manifest is on unless
        // the option is false, and skipped by default without an output path.
        if (!manifest || !outputDir()) return undefined;
        const path = resolve(outputDir(), manifest.fileName);
        const taken = new Set([
          // Every output, CSS and source maps included, can collide.
          ...allOutputs.map(output => resolve(context.cwd, output)),
          ...(result.outputFiles ?? []).map(file => file.path),
        ]);
        if (taken.has(path)) return { errors: toMessages(manifestCollision(manifest.fileName)) };
        const base = dirname(path);
        const written = build.initialOptions.write !== false;
        const nameOf = output => relative(base, resolve(context.cwd, output)).split(sep).join('/');
        // esbuild also lists exports for a file it copies, as the file and
        // copy loaders do. An exact copy of one file that Build Gates did not
        // compile holds no compiled code.
        const isCopy = output => {
          const { inputs: from = {}, bytes, entryPoint } = metaOutputs[output];
          const [[input, { bytesInOutput }] = ['', {}], ...others] = Object.entries(from);
          return entryPoint === undefined && others.length === 0 && bytesInOutput === bytes
            && !compiledFiles.has(resolve(context.cwd, input));
        };
        // Another build that writes to this directory may have recorded its
        // outputs in the same manifest: keep them (issue #129).
        if (written) {
          try {
            await mkdir(dirname(path), { recursive: true });
          } catch (error) {
            return { errors: [{ text: `Build Gates: could not write the manifest: ${error.message}` }] };
          }
        }
        // From here on without waiting: esbuild has written the outputs, so
        // parallel builds each see what the ones before them recorded.
        const compiledNames = compiledFiles.size > 0 ? outputs.filter(output => !isCopy(output)).map(nameOf) : [];
        // Every other output, assets included, replaces an earlier one of its name.
        const own = { began, compiled: compiledNames, other: allOutputs.map(nameOf).filter(name => !compiledNames.includes(name)) };
        const generate = options => serializeManifest(createManifest(resolution, {
          ...manifest, ...combineOutputs(path, resolution, { ...own, ...options }), cwd: context.cwd,
        }));
        if (!written) {
          // The caller writes the files, so nothing can add to the manifest
          // afterwards. Generate it when the caller reads it, with what other
          // builds in this process have finished by then: tsup runs one build
          // per format at the same time (issue #165).
          const promise = {
            build,
            manifest: createManifest(resolution, { ...manifest, cwd: context.cwd }),
            contents: new Map((result.outputFiles ?? []).map(file => [nameOf(file.path), file.contents])),
          };
          generate({ promise });
          result.outputFiles?.push({
            path,
            hash: '',
            get contents() { return new TextEncoder().encode(generate({ promise })); },
            // Other plugins may replace the contents of an output file.
            set contents(value) { Object.defineProperty(this, 'contents', { value, writable: true, enumerable: true }); },
            get text() { return new TextDecoder().decode(this.contents); },
          });
          return undefined;
        }
        const text = generate();
        try {
          writeFileSync(path, text);
          // Another host's builds in this process may write here too.
          settleOutputs(path, text, own);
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
          `compiled by Build Gates. ${unsupportedFileReason(importer) ?? packageReason(importer) ?? 'Check the include and exclude options, '
            + 'and place buildGates() before plugins that load the same files.'}`, { file: importer })),
      }));

      // esbuild calls onLoad for every module on each rebuild, and leaves
      // caching to the plugin. Keep what each module compiled to, for the
      // same source, target and config (issue #159).
      const cached = new Map();
      function compile(source, path, resolution) {
        const key = `${resolution.cacheKey}${manifest ? ':stamped' : ''}`;
        const known = cached.get(path);
        if (known?.source === source && known.key === key) return known.contents;
        const result = transform(source, {
          filename: path, resolution, stamp: manifest ? targetStamp(resolution) : undefined,
        });
        const contents = result && result.code + (result.map ? inlineMap(result.map) : '');
        cached.set(path, { source, key, contents });
        return contents;
      }

      build.onLoad({ filter: sourceFilter, namespace: 'file' }, async ({ path }) => {
        if (!include(path) || exclude(path)) return undefined;
        const source = await readFile(path, 'utf8');
        if (!mentionsStamp(source)) unstamped.add(path);
        // Leave every other file to esbuild and later plugins.
        if (!mentionsSpecifier(source)) return undefined;

        // onStart resolved the config for this build.
        const { error, resolution } = getState();
        if (error) return { errors: toMessages(error), watchFiles: watchFiles() };
        try {
          const contents = compile(source, path, resolution);
          // null: a module that only mentions the specifier and that Build
          // Gates cannot parse is esbuild's to load (#70).
          if (contents === null) return undefined;
          compiledFiles.add(path);
          return {
            contents,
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
