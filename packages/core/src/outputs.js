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
 * - `names`: each output, with what it was compiled for (`identities`: none
 *   for a file without compiled code, and several when builds for different
 *   targets wrote it at the same time, so that nothing tells which one is
 *   there), when that was recorded (`at`), and which version of the file it
 *   describes (`version`). A name is added once it is written, so a build that
 *   fails adds none.
 * - `promised`: the outputs of builds that leave the writing to their caller
 *   (issue #165), by the result's manifest. A rebuild supersedes its build's
 *   earlier result, which its caller can still write. Each output has the
 *   version of the file from before, which tells whether the caller has
 *   written it: a build only for its result, as in a test, writes nothing.
 *   `promised` on an output is when that was.
 * - `seen`: the manifest's text, and the version of its file, when `names` last
 *   took it into account. Another process can write the same text again after it
 *   replaced an output. Only the file's time tells, so two processes that do
 *   this within one step of the clock can't be told apart.
 * - `pending`: the records of manifests generated here that have not settled.
 *   `names` can be newer than these, so finding one on disk adds nothing. Those
 *   of a promise are its `pending`, until its caller has written its outputs.
 */
const onDisk = new Map();
/** The same for each other file system, such as an in-memory one a host writes to. */
const elsewhere = new WeakMap();

let order = 0;
const nextOrder = () => ++order;

/**
 * How old a file has to be before its time can tell a later change. Clocks move
 * in steps, such as 16 ms on Windows and 2 seconds on FAT, and a file written
 * twice within one keeps its time.
 */
const CLOCK_STEP = 2000;
/** The digest of each file that is old enough, with the time and size it had. */
const digests = new WeakMap();

/** Which file is at a path, by its time and size; undefined when there is none. */
function statOf(file, fs) {
  try {
    const { dev, ino, mtimeMs, size } = fs.statSync(file);
    return { mtimeMs, text: `${dev} ${ino} ${mtimeMs} ${size}` };
  } catch {
    return undefined;
  }
}

/** Which file is at a path, and which version of it, by its contents too; undefined when there is none. */
function versionOf(file, fs) {
  const stat = statOf(file, fs);
  if (stat === undefined) return undefined;
  if (!digests.has(fs)) digests.set(fs, new Map());
  const known = digests.get(fs).get(file);
  if (known?.text === stat.text) return known.version;
  let version;
  try {
    version = `${stat.text} ${digestOf(fs.readFileSync(file))}`;
  } catch {
    return undefined;
  }
  if (Date.now() - stat.mtimeMs > CLOCK_STEP) digests.get(fs).set(file, { text: stat.text, version });
  return version;
}

/** The nearest path at or above `file` that a file system has, with what identifies it; it stays the same while a build writes to it. */
function placeOf(file, fs) {
  for (let path = file; ; path = dirname(path)) {
    try {
      const { dev, ino } = fs.statSync(path);
      return { path, id: `${dev} ${ino}` };
    } catch {
      if (dirname(path) === path) return undefined;
    }
  }
}

/** Whether a host's file system object reaches the disk at `file`. A file can come or go meanwhile, so look again then. */
function reachesDisk(file, fs) {
  for (let tries = 0; tries < 3; tries += 1) {
    const place = placeOf(file, fs);
    const disk = placeOf(file, nodeFs);
    if (place?.path === disk?.path && place?.id === disk?.id) return place !== undefined;
  }
  return false;
}

/**
 * The state for `file` in the file system that holds it. Hosts reach the disk
 * through different objects, such as graceful-fs, so compare the file itself.
 * Not its time or size: another build can be writing it.
 */
function stateFor(file, fs) {
  let states = onDisk;
  if (fs !== nodeFs && !reachesDisk(file, fs)) {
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

const union = (...lists) => [...new Map(lists.flat().map(identity => [identity.stamp, identity])).values()];

const sameStamps = (a, b) => union(a, b).length === a.length && a.length === b.length;

const digestOf = contents => createHash('sha256').update(contents).digest('hex');

const pathOf = (file, name) => resolve(dirname(file), name);

const recordsKey = manifest => JSON.stringify([targetStamp(manifest),
  manifestRecords(manifest).map(({ stamp, outputs }) => [stamp, outputs])]);

/**
 * A manifest with the records of a build here that has not settled. Either that
 * build wrote it, or it failed, and another process built the same (issue
 * #167). `names` can be newer, so take only the files it lacks, or that changed
 * since it recorded them. A build here can have changed them too, and records
 * that when it settles, so these are no newer than what they replace. If a
 * caller here was to write the file as well, nothing says it was not later.
 * For a caller's manifest, `unwritten` has the files that callers were still to write.
 */
function adoptUnsettled(state, manifest, file, fs, unwritten) {
  const found = new Map();
  for (const { outputs, ...identity } of manifestRecords(manifest)) {
    for (const name of outputs) found.set(name, union(found.get(name) ?? [], identity));
  }
  const promised = new Set([...state.promised.values()].flatMap(({ names }) => names.map(({ name }) => name)));
  for (const name of new Set([...state.names.keys(), ...found.keys()])) {
    const recorded = state.names.get(name);
    const version = versionOf(pathOf(file, name), fs);
    if (version === undefined || recorded?.version === version || unwritten?.has(name)) continue;
    if (found.has(name)) state.names.set(name, { identities: found.get(name), at: promised.has(name) ? nextOrder() : recorded?.at ?? 0, version });
    else if (!unwritten) state.names.delete(name);
  }
}

/**
 * Take the manifest on disk into account, when another process wrote it since
 * this one last looked. Returns the names it records.
 */
function adopt(state, text, file, fs) {
  const adopted = new Set();
  const version = versionOf(file, fs);
  if (text === undefined || (text === state.seen?.text && version === state.seen.version)) return adopted;
  const manifest = parse(text);
  if (!isManifest(manifest)) return adopted;
  const key = recordsKey(manifest);
  const promises = [...state.promised.values()];
  const last = promises.findLastIndex(({ pending }) => pending.has(key));
  if (last >= 0) {
    // A caller's own. It also lists what was promised before it, whose callers may write that since.
    adoptUnsettled(state, manifest, file, fs, new Set(promises.slice(0, last + 1).flatMap(({ names }) => names.map(({ name }) => name))));
    return adopted;
  }
  if (state.pending.has(key)) {
    adoptUnsettled(state, manifest, file, fs);
    state.seen = { text, version };
    return adopted;
  }
  // Another process may have replaced any of this one's outputs. One that it
  // replaced without compiled code isn't listed (issue #180). A file that it
  // doesn't list and didn't touch can be one it didn't see, whatever target it
  // built for: forgetting that would hide the target it holds (issue #167).
  const listed = new Set(manifestRecords(manifest).flatMap(({ outputs }) => outputs));
  for (const [name, { version }] of state.names) {
    if (!listed.has(name) && version !== undefined && versionOf(pathOf(file, name), fs) !== version) state.names.delete(name);
  }
  const at = nextOrder();
  for (const { outputs, ...identity } of manifestRecords(manifest)) {
    for (const name of outputs) {
      const others = adopted.has(name) ? state.names.get(name).identities : [];
      state.names.set(name, { identities: union(others, identity), at, version: versionOf(pathOf(file, name), fs) });
      adopted.add(name);
    }
  }
  // It wrote those names after any caller here did, unless the contents say
  // otherwise. A caller that writes one from here on replaces it.
  for (const entry of [...state.promised.values()].flatMap(({ names }) => names)) {
    if (!adopted.has(entry.name)) continue;
    const now = versionOf(pathOf(file, entry.name), fs);
    if (now !== undefined && entry.digest !== undefined && entry.digest === digestOf(fs.readFileSync(pathOf(file, entry.name)))) continue;
    Object.assign(entry, { before: now, began: nextOrder() });
  }
  state.seen = { text, version };
  return adopted;
}

/**
 * The point where a build starts to write its files, in the order of what
 * builds here do. The manifest already at `file` is from before it, and what
 * is recorded after it is from a build that overlaps, so that either can have
 * written last.
 */
export function beginOutputs(file, fs = nodeFs) {
  if (file !== undefined && isUsable(fs)) adopt(stateFor(file, fs), readText(file, fs), file, fs);
  return nextOrder();
}

/** The manifest's `stamp`, `outputs` and `others` for these names, for a build with this identity. */
function recordsOf(names, own) {
  const byStamp = new Map();
  for (const [name, identities] of names) {
    for (const identity of identities) {
      if (!byStamp.has(identity.stamp)) byStamp.set(identity.stamp, { ...identity, outputs: [] });
      byStamp.get(identity.stamp).outputs.push(name);
    }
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

/** A manifest with these records in place of its own. */
function withRecords({ stamp: _stamp, outputs: _outputs, others: _others, ...rest }, names) {
  return serializeManifest({ ...rest, ...recordsOf(names, identityOf(rest)) });
}

/** The promised outputs that their callers have written since, by name. */
function writtenPromises(state, file, fs) {
  const byName = new Map();
  for (const { names } of state.promised.values()) {
    for (const entry of names) {
      const now = versionOf(pathOf(file, entry.name), fs);
      if (now !== undefined && now !== entry.before) byName.set(entry.name, [...byName.get(entry.name) ?? [], entry]);
    }
  }
  return byName;
}

/**
 * What a promised file was compiled for. When something else claims the name
 * as well, the contents tell, unless the caller changed them. Then it can be
 * any of them.
 */
function identitiesOf(entries, { file, fs, recorded }) {
  const claimed = union(...entries.map(({ identities }) => identities));
  const overlaps = recorded && entries.some(({ promised }) => recorded.at > promised);
  if (claimed.length + entries.filter(({ identities }) => identities.length === 0).length < 2 && !overlaps) return claimed;
  const digest = digestOf(fs.readFileSync(pathOf(file, entries[0].name)));
  const match = entries.findLast(entry => entry.digest === digest);
  if (match) return match.identities;
  return overlaps ? union(claimed, recorded.identities) : claimed;
}

/**
 * Drop the names whose files are gone, and return the rest, with those that
 * were promised and written.
 */
function present(state, file, fs) {
  for (const name of state.names.keys()) if (!fs.existsSync(pathOf(file, name))) state.names.delete(name);
  const names = new Map([...state.names].map(([name, { identities }]) => [name, identities]));
  for (const [name, entries] of writtenPromises(state, file, fs)) {
    names.set(name, identitiesOf(entries, { file, fs, recorded: state.names.get(name) }));
  }
  return names;
}

/** Add a build's promise. What earlier ones promised and wrote is in the past now, so record it first. */
function addPromise(state, file, fs, ours, { build, manifest, contents }) {
  for (const [name, entries] of writtenPromises(state, file, fs)) {
    const identities = identitiesOf(entries, { file, fs, recorded: state.names.get(name) });
    const version = versionOf(pathOf(file, name), fs);
    state.names.set(name, { identities, at: nextOrder(), version });
    // Several builds that promised one name can still be writing it.
    if (entries.length > 1) {
      for (const entry of entries) entry.before = version;
      continue;
    }
    for (const [key, promised] of state.promised) {
      promised.names = promised.names.filter(entry => entry !== entries[0]);
      if (promised.names.length === 0) state.promised.delete(key);
    }
  }
  // Keep what the build's earlier results promised, as the caller may still
  // write them, except what this one promises again for the same target.
  const identities = new Map(ours);
  for (const [key, promised] of state.promised) {
    if (promised.build !== build) continue;
    promised.superseded = true;
    promised.names = promised.names.filter(entry => !identities.has(entry.name) || !sameStamps(entry.identities, identities.get(entry.name)));
    if (promised.names.length === 0) state.promised.delete(key);
  }
  registered.add(manifest);
  state.promised.set(manifest, {
    build,
    manifest,
    pending: new Set(),
    names: ours.map(([name, identities]) => ({
      name, identities, promised: nextOrder(), began: nextOrder(), before: versionOf(pathOf(file, name), fs),
      digest: contents?.has(name) ? digestOf(contents.get(name)) : undefined,
    })),
  });
  repairAtExit();
}

/** The results whose promise has been added, so that reading an older one again adds nothing. */
const registered = new WeakSet();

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
    try {
      adopt(state, text, file, nodeFs);
      const names = present(state, file, nodeFs);
      const settled = withRecords(current ?? [...state.promised.values()].at(-1).manifest, names);
      if (settled !== text) nodeFs.writeFileSync(file, settled);
    } catch {
      // The process is ending, and the manifest its caller wrote stays.
    }
  }
}

const ownNames = (identity, { compiled, other = [] }) =>
  [...other.map(name => [name, []]), ...compiled.map(name => [name, [identity]])];

/**
 * The `stamp`, `outputs` and `others` for the manifest a build is about to
 * write to `file`: its own compiled outputs, and those that the manifest
 * already there or other builds in this process record and that still exist.
 * `others` has those compiled for another target or config. Call
 * `settleOutputs` once the build has written its files.
 *
 * @param {string} file the manifest's absolute path
 * @param {{ target: string, configDigest: string }} resolution
 * @param {{ compiled: readonly string[], other?: readonly string[], fs?: typeof nodeFs,
 *   promise?: { build: object, manifest: object, contents?: Map<string, Uint8Array> } }} outputs
 *   relative to the manifest: the build's outputs that hold compiled code, and
 *   its others, which replace any earlier output of the same name. `promise`
 *   is for a build whose caller writes its files, manifest included: what
 *   identifies the build, its manifest without records, and its outputs'
 *   contents.
 */
export function combineOutputs(file, resolution, { compiled, other = [], fs = nodeFs, promise }) {
  const own = identityOf(resolution);
  const ours = ownNames(own, { compiled, other });
  if (!isUsable(fs)) return recordsOf(new Map(ours), own);
  const state = stateFor(file, fs);
  adopt(state, readText(file, fs), file, fs);
  // Not again for the same result: its files may be written by now.
  if (promise && !registered.has(promise.manifest)) addPromise(state, file, fs, ours, promise);
  const names = present(state, file, fs);
  // Other callers may be about to write theirs, at the same time as this one.
  // Or they never will, or have and something else has replaced the file, so
  // keep what is recorded as well (issue #179).
  if (promise) {
    for (const { names: promised, superseded } of state.promised.values()) {
      if (!superseded) for (const { name, identities } of promised) names.set(name, union(names.get(name) ?? [], identities));
    }
  }
  for (const [name, identities] of ours) names.set(name, identities);
  const records = recordsOf(names, own);
  // Nothing for a result read again after its outputs were written.
  (promise ? state.promised.get(promise.manifest) : state)?.pending.add(recordsKey({ tool: 'build-gates', schemaVersion: 1, ...own, stamp: undefined, ...records }));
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
 * @param {{ compiled: readonly string[], other?: readonly string[], began?: number, fs?: typeof nodeFs }} options
 *   `compiled` and `other` as for `combineOutputs`: this build's own outputs,
 *   without those its manifest took over from an earlier one. `began` is an
 *   `beginOutputs()` from before the build wrote any of them.
 */
export function settleOutputs(file, source, { compiled, other = [], began = nextOrder(), fs = nodeFs }) {
  if (!isUsable(fs) || !fs.existsSync(file)) return;
  const own = JSON.parse(source);
  const text = readText(file, fs);
  const current = parse(text);
  // Replaced since by something else.
  if (current !== undefined && !isManifest(current)) return;

  const state = stateFor(file, fs);
  // A manifest another process wrote after this build's: it wrote the names
  // it lists last too.
  const later = text === source ? new Set() : adopt(state, text, file, fs);
  state.pending.delete(recordsKey(own));
  for (const [name, identities] of ownNames(identityOf(own), { compiled, other })) {
    if (later.has(name)) continue;
    // A build that overlapped with this one wrote the name too. Hosts finish
    // in any order, so it can be either's: record both, and a build for
    // either target that bundles it fails.
    const recorded = state.names.get(name);
    const overlaps = recorded && recorded.at > began ? [recorded.identities] : [];
    // So can the caller of a build that promised it.
    const promises = [...state.promised.values()].flatMap(({ names }) => names).filter(entry => entry.name === name);
    const now = versionOf(pathOf(file, name), fs);
    let match;
    if (now !== undefined && promises.some(entry => entry.digest !== undefined && !sameStamps(entry.identities, identities))) {
      const digest = digestOf(fs.readFileSync(pathOf(file, name)));
      match = promises.findLast(entry => entry.digest === digest);
    }
    for (const entry of promises) if (entry.began > began) overlaps.push(entry.identities);
    state.names.set(name, { identities: match?.identities ?? union(...overlaps, identities), at: nextOrder(), version: now });
    // A caller that writes its file from here on replaces this build's.
    for (const entry of promises) Object.assign(entry, { before: now, began: nextOrder() });
  }
  const last = current !== undefined && targetStamp(current) !== targetStamp(own) ? current : own;
  const settled = withRecords(last, present(state, file, fs));
  if (settled !== text) fs.writeFileSync(file, settled);
  state.seen = { text: settled, version: versionOf(file, fs) };
}
