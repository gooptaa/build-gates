import { createRequire } from 'node:module';
import { isAbsolute, relative, sep } from 'node:path';

const { version } = createRequire(import.meta.url)('../package.json');

/** The manifest file name when the adapter `manifest` option is `true`. */
export const DEFAULT_MANIFEST_FILE = 'build-gates.json';

/**
 * Build metadata that names the target an artifact was compiled for. It is
 * provenance, not an attestation: nothing signs it. It holds no timestamps, so
 * the same inputs give the same bytes. `groups` appears only when the config
 * has groups, so other manifests are unchanged (ADR 0013). `targetSource` and
 * `overridden` appear only when a lower source named another target.
 * `configFile` is the config's path relative to the build's working directory
 * (issue #81), in posix form, so the same project gives the same bytes on any
 * machine, and a config found above the project shows as a `../` path.
 *
 * @param {{ target: string, config: { environments: readonly string[], groups?: Readonly<Record<string, readonly string[]>> },
 *   configDigest: string, targetSource?: string, overridden?: readonly { source: string, value: unknown }[] }} resolution
 * `stamp` and `outputs` (ADR 0016) appear only for a build that compiled a
 * module: the build's stamp, and its JavaScript outputs relative to the
 * manifest's directory, sorted, so a later build that bundles one of them can
 * tell what it was compiled for. `others` lists outputs still in the directory
 * that earlier builds compiled for another target or config, with each one's
 * target, config digest and stamp (issue #164). `build-gates report` writes
 * none of them.
 *
 * @param {{ sourceRevision?: string, cwd?: string, stamp?: string, outputs?: readonly string[],
 *   others?: readonly { target: string, configDigest: string, stamp: string, outputs: readonly string[] }[] }} [details]
 *   `cwd`: the build's working directory, which configFile is relative to.
 */
export function createManifest(resolution, { sourceRevision, cwd, stamp, outputs, others } = {}) {
  // Sources that named another target than the one built (issue #63). Only
  // when there are some, so other manifests are unchanged.
  const overridden = (resolution.overridden ?? []).filter(({ value }) => value !== resolution.target);
  if (sourceRevision !== undefined && (typeof sourceRevision !== 'string' || sourceRevision === '')) {
    throw new TypeError('The Build Gates manifest sourceRevision must be a non-empty string.');
  }
  return {
    tool: 'build-gates',
    schemaVersion: 1,
    target: resolution.target,
    ...(overridden.length > 0 && {
      targetSource: resolution.targetSource,
      overridden: overridden.map(({ source, value }) => ({ source, target: value })),
    }),
    environments: [...resolution.config.environments],
    ...(resolution.config.groups && {
      groups: Object.fromEntries(Object.entries(resolution.config.groups).map(([name, members]) => [name, [...members]])),
    }),
    configDigest: resolution.configDigest,
    ...(resolution.configFile && cwd && { configFile: relative(cwd, resolution.configFile).split(sep).join('/') }),
    compilerVersion: version,
    ...(sourceRevision !== undefined && { sourceRevision }),
    ...(stamp !== undefined && { stamp, outputs: [...new Set(outputs ?? [])].sort() }),
    ...(others !== undefined && { others }),
  };
}

/** The manifest as a file's contents. */
export const serializeManifest = manifest => `${JSON.stringify(manifest, null, 2)}\n`;

/**
 * Validate an adapter `manifest` option: `true` for the default file name, a
 * file name relative to the output directory, or `{ fileName?, sourceRevision? }`.
 * Without the option the manifest is on, with the default file name, and
 * `implicit`, so a host that has no output directory skips it instead of
 * failing (ADR 0016). Returns undefined when the manifest is off: `false`.
 *
 * @param {unknown} option
 * @returns {{ fileName: string, sourceRevision?: string, implicit?: true } | undefined}
 */
export function parseManifestOption(option) {
  if (option === false) return undefined;
  if (option === undefined) return { fileName: DEFAULT_MANIFEST_FILE, implicit: true };
  const value = option === true ? {} : typeof option === 'string' ? { fileName: option } : option;
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new TypeError('The Build Gates manifest option must be true, a file name, or { fileName, sourceRevision }.');
  }
  const unknown = Object.keys(value).filter(key => key !== 'fileName' && key !== 'sourceRevision');
  if (unknown.length > 0) throw new TypeError(`Unknown Build Gates manifest options: ${unknown.join(', ')}.`);
  const { fileName = DEFAULT_MANIFEST_FILE, sourceRevision } = value;
  if (typeof fileName !== 'string' || fileName === '' || isAbsolute(fileName)
    || fileName.split(/[\\/]/).some(part => part === '..' || part === '')) {
    throw new TypeError('The Build Gates manifest fileName must be a relative path inside the output directory.');
  }
  if (sourceRevision !== undefined && (typeof sourceRevision !== 'string' || sourceRevision === '')) {
    throw new TypeError('The Build Gates manifest sourceRevision must be a non-empty string.');
  }
  return { fileName, ...(sourceRevision !== undefined && { sourceRevision }) };
}
