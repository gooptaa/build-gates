// The compiled outputs a manifest records, across the builds that write it
// (issue #129). Builds that share an output directory, such as a library's
// ES module and CommonJS builds, write the same manifest file. Each one must
// keep what the others recorded, or their outputs would have no provenance.
import nodeFs from 'node:fs';
import { dirname, resolve } from 'node:path';

import { serializeManifest } from './manifest.js';
import { isStampedManifest, targetStamp } from './provenance.js';

/**
 * The compiled outputs that builds in this process have written, by manifest
 * path. Parallel builds can each replace the manifest the other wrote, so the
 * file alone does not have them. An output is added once it is written, so a
 * build that fails adds none. `replaced` are those that a later build wrote
 * without compiled code, which a slower build may still list.
 */
const onDisk = new Map();
/** The same for each other file system, such as an in-memory one a host writes to. */
const elsewhere = new WeakMap();

/**
 * The records for the file system that holds `file`. Hosts reach the disk
 * through different objects, such as graceful-fs, so compare the file itself.
 */
function recordsFor(file, fs) {
  const identity = system => {
    try {
      const { dev, ino, mtimeMs } = system.statSync(file);
      return `${dev} ${ino} ${mtimeMs}`;
    } catch {
      return undefined;
    }
  };
  if (fs === nodeFs || (identity(fs) !== undefined && identity(fs) === identity(nodeFs))) return onDisk;
  if (!elsewhere.has(fs)) elsewhere.set(fs, new Map());
  return elsewhere.get(fs);
}

function readText(file, fs) {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch {
    return undefined;
  }
}

function parse(text) {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

const isManifest = value => value?.tool === 'build-gates' && value.schemaVersion === 1;

/** Whether a host's file system can be used to read and update a manifest. */
const isUsable = fs => ['existsSync', 'readFileSync', 'writeFileSync'].every(name => typeof fs?.[name] === 'function');

/**
 * The `stamp` and `outputs` for the manifest a build is about to write to
 * `file`: its own compiled outputs, and those the manifest already there
 * records for the same target and config that still exist. A manifest for
 * another target or config is replaced. Call `settleOutputs` once the build
 * has written its files.
 *
 * @param {string} file the manifest's absolute path
 * @param {{ target: string, configDigest: string }} resolution
 * @param {{ compiled: readonly string[], other?: readonly string[], fs?: typeof nodeFs }} outputs
 *   relative to the manifest: the build's outputs that hold compiled code, and
 *   its others, which replace any earlier output of the same name.
 */
export function combineOutputs(file, resolution, { compiled, other = [], fs = nodeFs }) {
  const stamp = targetStamp(resolution);
  const outputs = new Set(compiled);
  const earlier = isUsable(fs) ? parse(readText(file, fs)) : undefined;
  const written = earlier === undefined ? undefined : recordsFor(file, fs);
  if (isStampedManifest(earlier) && earlier.stamp === stamp) {
    for (const output of earlier.outputs) {
      if (!other.includes(output) && fs.existsSync(resolve(dirname(file), output))) outputs.add(output);
      // Another process may have compiled it again.
      written.get(file)?.replaced.delete(output);
    }
  } else if (isManifest(earlier) && targetStamp(earlier) !== stamp) {
    // Another build, perhaps in another process, has since written here for
    // another target or config, and may have replaced this process's outputs.
    written.delete(file);
  }
  return outputs.size > 0 ? { stamp, outputs: [...outputs] } : {};
}

/**
 * After a build has written its files, its manifest included: add the
 * outputs that other builds in this process wrote for the same target and
 * config, whose manifest this one may have replaced, and drop those that are
 * gone, as when the host cleaned the directory. This reads and writes in one
 * step, and every build does it after its own write, so the last one to
 * finish also repairs a manifest that two overlapping writes garbled.
 *
 * @param {string} file the manifest's absolute path
 * @param {string} source the manifest this build wrote
 * @param {{ compiled: readonly string[], other?: readonly string[], fs?: typeof nodeFs }} options
 *   `compiled` and `other` as for `combineOutputs`: this build's own outputs,
 *   without those its manifest took over from an earlier one
 */
export function settleOutputs(file, source, { compiled, other = [], fs = nodeFs }) {
  if (!isUsable(fs) || !fs.existsSync(file)) return;
  const own = JSON.parse(source);
  const stamp = targetStamp(own);
  const text = readText(file, fs);
  const current = parse(text);
  // Replaced since by a build for another target, or by something else.
  if (current !== undefined && !(isManifest(current) && targetStamp(current) === stamp)) return;

  const written = recordsFor(file, fs);
  if (written.get(file)?.stamp !== stamp) written.set(file, { stamp, outputs: new Set(), replaced: new Set() });
  const { outputs, replaced } = written.get(file);
  for (const output of compiled) replaced.delete(output);
  for (const output of other) replaced.add(output);
  for (const output of [...current?.outputs ?? own.outputs ?? [], ...compiled]) outputs.add(output);
  for (const output of outputs) {
    if (replaced.has(output) || !fs.existsSync(resolve(dirname(file), output))) outputs.delete(output);
  }
  const { stamp: _stamp, outputs: _outputs, ...rest } = own;
  const settled = serializeManifest(outputs.size > 0 ? { ...rest, stamp, outputs: [...outputs].sort() } : rest);
  if (settled !== text) fs.writeFileSync(file, settled);
}
