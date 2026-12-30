// The compiled outputs a manifest records, across the builds that write it
// (issue #129). Builds that share an output directory, such as a library's
// ES module and CommonJS builds, write the same manifest file. Each one must
// keep what the others recorded, or their outputs would have no provenance.
// That includes builds for another target (issue #164): their files are still
// there, and a later build may bundle one.
import { createHash } from 'node:crypto';
import nodeFs from 'node:fs';
import { dirname, resolve } from 'node:path';

import { serializeManifest } from './manifest.js';
import { manifestRecords, targetStamp } from './provenance.js';

/**
 * What builds in this process know about each manifest, by its path. Parallel
 * builds can each replace the manifest the other wrote, so the file alone
 * does not have everything.
 *
 * - `names`: each output, with what it was compiled for, or null once a build
 *   wrote it without compiled code. The last build to write a name decides.
 *   A name is added once it is written, so a build that fails adds none.
 * - `promised`: the same for builds that leave the writing to their caller
 *   (issue #165), by build, so that a rebuild replaces its own. Each name has
 *   the version of the file from before, which tells whether the caller has
 *   written it: a build only for its result, as in a test, writes nothing.
 *   A digest of the contents tells which build a file is from when several
 *   promised its name.
 * - `seen`: the manifest's text when `names` last took it into account.
 * - `pending`: the records of manifests generated here that have not settled.
 *   `names` can be newer than these, so finding one on disk adds nothing.
 */
const onDisk = new Map();
/** The same for each other file system, such as an in-memory one a host writes to. */
const elsewhere = new WeakMap();

/** Which file is at a path, and which version of it; undefined when there is none. */
function versionOf(file, fs) {
  try {
    const { dev, ino, mtimeMs, size } = fs.statSync(file);
    return `${dev} ${ino} ${mtimeMs} ${size}`;
  } catch {
    return undefined;
  }
}

/**
 * The state for `file` in the file system that holds it. Hosts reach the disk
 * through different objects, such as graceful-fs, so compare the file itself.
 */
function stateFor(file, fs) {
  let states = onDisk;
  if (fs !== nodeFs && (versionOf(file, fs) === undefined || versionOf(file, fs) !== versionOf(file, nodeFs))) {
    if (!elsewhere.has(fs)) elsewhere.set(fs, new Map());
    states = elsewhere.get(fs);
  }
  if (!states.has(file)) states.set(file, { names: new Map(), promised: new Map(), seen: undefined, pending: new Set() });
  return states.get(file);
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

/** What an output was compiled for. */
const identityOf = ({ target, configDigest }) => ({ target, configDigest, stamp: targetStamp({ target, configDigest }) });

const recordsKey = manifest => JSON.stringify([targetStamp(manifest),
  manifestRecords(manifest).map(({ stamp, outputs }) => [stamp, outputs])]);

/**
 * Take the manifest on disk into account, when another process wrote it since
 * this one last looked. Returns the names it records.
 */
function adopt(state, text) {
  const adopted = new Set();
  if (text === undefined || text === state.seen) return adopted;
  const manifest = parse(text);
  if (!isManifest(manifest) || state.pending.has(recordsKey(manifest))) return adopted;
  // Another process that built for another target may have replaced any of
  // this one's outputs. One that built for the same target keeps them.
  const stamp = targetStamp(manifest);
  for (const [name, identity] of state.names) if (identity && identity.stamp !== stamp) state.names.delete(name);
  for (const { outputs, ...identity } of manifestRecords(manifest)) {
    for (const name of outputs) {
      state.names.set(name, identity);
      adopted.add(name);
    }
  }
  state.seen = text;
  return adopted;
}

/** The manifest's `stamp`, `outputs` and `others` for these names, for a build with this identity. */
function recordsOf(names, own) {
  const byStamp = new Map();
  for (const [name, identity] of names) {
    if (!identity) continue;
    if (!byStamp.has(identity.stamp)) byStamp.set(identity.stamp, { ...identity, outputs: [] });
    byStamp.get(identity.stamp).outputs.push(name);
  }
  const mine = byStamp.get(own.stamp);
  byStamp.delete(own.stamp);
  const others = [...byStamp.values()].map(({ outputs, ...identity }) => ({ ...identity, outputs: outputs.sort() }))
    .sort((a, b) => (a.stamp < b.stamp ? -1 : 1));
  return {
    ...(mine && { stamp: own.stamp, outputs: mine.outputs.sort() }),
    ...(others.length > 0 && { others }),
  };
}

const digestOf = contents => createHash('sha256').update(contents).digest('hex');

/** The names builds promised that their callers have written since, by what each was compiled for. */
function promisedNames(state, file, fs, current) {
  const byName = new Map();
  for (const { names } of state.promised.values()) {
    for (const entry of names) {
      const now = versionOf(resolve(dirname(file), entry.name), fs);
      if (now !== undefined && now !== entry.before) byName.set(entry.name, [...byName.get(entry.name) ?? [], entry]);
    }
  }
  return [...byName].map(([name, entries]) => {
    if (new Set(entries.map(({ identity }) => identity?.stamp)).size > 1) {
      // Builds for two targets promised this name, and their callers can write
      // in any order. The contents tell which one it is, unless the caller
      // changed them; then the manifest it wrote does.
      const digest = digestOf(fs.readFileSync(resolve(dirname(file), name)));
      const match = entries.findLast(entry => entry.digest === digest);
      if (match) return [name, match.identity];
      const record = manifestRecords(current).find(({ outputs }) => outputs.includes(name));
      if (record) return [name, identityOf(record)];
    }
    return [name, entries.at(-1).identity];
  });
}

/** Drop the names whose files are gone, and return the rest with those promised and written. */
function present(state, file, fs, current) {
  for (const name of state.names.keys()) if (!fs.existsSync(resolve(dirname(file), name))) state.names.delete(name);
  return new Map([...state.names, ...promisedNames(state, file, fs, current)]);
}

/** A manifest with these records in place of its own. */
function withRecords({ stamp: _stamp, outputs: _outputs, others: _others, ...rest }, names) {
  return serializeManifest({ ...rest, ...recordsOf(names, identityOf(rest)) });
}

let repairsAtExit = false;
/**
 * Callers write the manifests of promised builds themselves, and tsup writes
 * one per format to the same path at the same time, so a shorter one can land
 * on a longer one or be the last. Nothing tells a build when its caller is
 * done, except the end of the process: rewrite each manifest then with what
 * the callers wrote.
 */
function repairAtExit() {
  if (repairsAtExit) return;
  repairsAtExit = true;
  process.once('exit', settlePromised);
}

/** Exported for tests. Never creates a manifest, and leaves a file that is not one alone. */
export function settlePromised() {
  for (const [file, state] of onDisk) {
    if (state.promised.size === 0) continue;
    const text = readText(file, nodeFs);
    if (text === undefined) continue;
    const current = parse(text);
    if (current === undefined ? !text.includes('"tool": "build-gates"') : !isManifest(current)) continue;
    adopt(state, text);
    const settled = withRecords(current ?? [...state.promised.values()].at(-1).manifest, present(state, file, nodeFs, current));
    try {
      if (settled !== text) nodeFs.writeFileSync(file, settled);
    } catch {
      // The process is ending, and the manifest its caller wrote stays.
    }
  }
}

const ownNames = (identity, { compiled, other = [] }) =>
  [...other.map(name => [name, null]), ...compiled.map(name => [name, identity])];

/**
 * The `stamp`, `outputs` and `others` for the manifest a build is about to
 * write to `file`: its own compiled outputs, and those that the manifest
 * already there or other builds in this process record and that still exist.
 * `others` has those compiled for another target or config. Call
 * `settleOutputs` once the build has written its files.
 *
 * @param {string} file the manifest's absolute path
 * @param {{ target: string, configDigest: string }} resolution
 * @param {{ compiled: readonly string[], other?: readonly string[], fs?: typeof nodeFs, promise?: { build: object, manifest: object, contents?: Map<string, Uint8Array> } }} outputs
 *   relative to the manifest: the build's outputs that hold compiled code, and
 *   its others, which replace any earlier output of the same name. `promise`
 *   is for a build whose caller writes its files, manifest included: what
 *   identifies the build, its manifest without records, and its outputs' contents.
 */
export function combineOutputs(file, resolution, { compiled, other = [], fs = nodeFs, promise }) {
  const own = identityOf(resolution);
  const ours = ownNames(own, { compiled, other });
  if (!isUsable(fs)) return recordsOf(new Map(ours), own);
  const state = stateFor(file, fs);
  const text = readText(file, fs);
  const earlier = parse(text);
  adopt(state, text);
  // Not again for the same build's result: its files may be written by now.
  if (promise && state.promised.get(promise.build)?.manifest !== promise.manifest) {
    // Last, so that a rebuild counts as the latest to write its names.
    state.promised.delete(promise.build);
    state.promised.set(promise.build, {
      manifest: promise.manifest,
      names: ours.map(([name, identity]) => ({
        name, identity, before: versionOf(resolve(dirname(file), name), fs),
        digest: promise.contents?.has(name) ? digestOf(promise.contents.get(name)) : undefined,
      })),
    });
    repairAtExit();
  }
  const names = present(state, file, fs, earlier);
  // Other callers may be about to write theirs, at the same time as this one.
  if (promise) {
    for (const promised of state.promised.values()) for (const { name, identity } of promised.names) names.set(name, identity);
  }
  for (const [name, identity] of ours) names.set(name, identity);
  const records = recordsOf(names, own);
  state.pending.add(recordsKey({ tool: 'build-gates', schemaVersion: 1, ...own, stamp: undefined, ...records }));
  return records;
}

/**
 * After a build has written its files, its manifest included: record its
 * outputs, add those that other builds in this process wrote, whose manifest
 * this one may have replaced, and drop those that are gone, as when the host
 * cleaned the directory. This reads and writes in one step, and every build
 * does it after its own write, so the last one to finish also repairs a
 * manifest that two overlapping writes garbled. The manifest keeps naming the
 * target of the build that wrote it last.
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
  const text = readText(file, fs);
  const current = parse(text);
  // Replaced since by something else.
  if (current !== undefined && !isManifest(current)) return;

  const state = stateFor(file, fs);
  // A manifest another process wrote after this build's: it wrote the names
  // it lists last too.
  const later = text === source ? new Set() : adopt(state, text);
  state.pending.delete(recordsKey(own));
  for (const [name, identity] of ownNames(identityOf(own), { compiled, other })) {
    if (later.has(name)) continue;
    state.names.set(name, identity);
    for (const promised of state.promised.values()) promised.names = promised.names.filter(entry => entry.name !== name);
  }
  const last = current !== undefined && targetStamp(current) !== targetStamp(own) ? current : own;
  const settled = withRecords(last, present(state, file, fs, current));
  if (settled !== text) fs.writeFileSync(file, settled);
  state.seen = settled;
}
