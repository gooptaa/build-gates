// The compiled outputs a manifest records, across the builds that write it
// (issue #129). Builds that share an output directory, such as a library's
// ES module and CommonJS builds, write the same manifest file. Each one must
// keep what the others recorded, or their outputs would have no provenance.
import nodeFs from 'node:fs';
import { dirname, resolve } from 'node:path';

import { serializeManifest } from './manifest.js';
import { isStampedManifest, targetStamp } from './provenance.js';

/**
 * What the builds in this process recorded, by manifest path: outputs of the
 * same build or of parallel builds can all be generated before any is
 * written, so the file alone does not have them. Each output maps to whether
 * its build has written it.
 */
const records = new Map();

function readManifest(file, fs) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return undefined;
  }
}

/** Whether a host's file system can be used to read and update a manifest. */
const isUsable = fs => ['existsSync', 'readFileSync', 'writeFileSync'].every(name => typeof fs?.[name] === 'function');

/**
 * The `stamp` and `outputs` for the manifest a build is about to write to
 * `file`: its own compiled outputs, and those an earlier or parallel build
 * for the same target and config recorded there that still exist. A manifest
 * for another target or config is replaced. Call `settleOutputs` once the
 * build has written its files.
 *
 * @param {string} file the manifest's absolute path
 * @param {{ target: string, configDigest: string }} resolution
 * @param {{ compiled: readonly string[], other?: readonly string[], fs?: typeof nodeFs }} outputs
 *   relative to the manifest: the build's outputs that hold compiled code, and
 *   its others, which replace any earlier output of the same name.
 */
export function combineOutputs(file, resolution, { compiled, other = [], fs = nodeFs }) {
  const stamp = targetStamp(resolution);
  if (records.get(file)?.stamp !== stamp) records.set(file, { stamp, outputs: new Map() });
  const { outputs } = records.get(file);
  const earlier = isUsable(fs) ? readManifest(file, fs) : undefined;
  if (isStampedManifest(earlier) && earlier.stamp === stamp) {
    for (const output of earlier.outputs) if (!outputs.has(output)) outputs.set(output, true);
  } else if (earlier) {
    // Another process has since built here for another target or config, and
    // may have replaced what this one wrote. What it has yet to write stays.
    for (const [output, written] of outputs) if (written) outputs.delete(output);
  }
  for (const output of other) outputs.delete(output);
  const own = new Set(compiled);
  for (const output of own) outputs.set(output, false);
  const listed = [...outputs.keys()].filter(output => own.has(output)
    || (isUsable(fs) && fs.existsSync(resolve(dirname(file), output))));
  return listed.length > 0 || own.size > 0 ? { stamp, outputs: listed } : {};
}

/**
 * After a build has written its files: update its manifest if a parallel
 * build recorded outputs since, or if a listed output is gone, as when the
 * host cleaned the directory. Only a manifest for this target and config is
 * touched.
 */
export function settleOutputs(file, resolution, { fs = nodeFs } = {}) {
  const stamp = targetStamp(resolution);
  const record = records.get(file);
  if (record?.stamp !== stamp || !isUsable(fs)) return;
  const manifest = readManifest(file, fs);
  if (manifest?.tool !== 'build-gates' || manifest.schemaVersion !== 1 || targetStamp(manifest) !== stamp) return;
  const outputs = [...record.outputs.keys()].filter(output => fs.existsSync(resolve(dirname(file), output))).sort();
  for (const output of outputs) record.outputs.set(output, true);
  if (outputs.length === 0 || JSON.stringify(outputs) === JSON.stringify(manifest.outputs)) return;
  fs.writeFileSync(file, serializeManifest({ ...manifest, stamp, outputs }));
}
