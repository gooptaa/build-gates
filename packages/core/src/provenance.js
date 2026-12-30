// Detecting code compiled ahead of time for another target or config
// (ADR 0016, issue #61). A build records what it compiled for as a stamp, in
// its manifest and in a comment on each compiled module. A later build that
// bundles that output compares the stamp with its own and fails on a
// mismatch.
import { createHash } from 'node:crypto';

import { parse } from '@babel/parser';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, relative, sep } from 'node:path';

import { BuildGatesError, codes, quoteName } from './diagnostics.js';
import { DEFAULT_MANIFEST_FILE } from './manifest.js';

/**
 * The stamp for a resolution: a scheme version and a truncated digest of the
 * target and the config digest. It names the pair without printing the
 * target, which can identify a customer, in shipped code.
 *
 * @param {{ target: string, configDigest: string }} resolution
 */
export function targetStamp({ target, configDigest }) {
  const digest = createHash('sha256').update(JSON.stringify([target, configDigest])).digest('hex');
  return `bg1:${digest.slice(0, 16)}`;
}

/** The legal comment the compiler appends to a module it compiled. */
export const stampComment = stamp => `/*! build-gates ${stamp} */`;

/** Whether code could hold a stamp: without its text, there is nothing to check in it. */
export const mentionsStamp = code => code.includes('/*! build-gates bg1:');

const commentText = /^! build-gates (bg1:[0-9a-f]{16}) $/;
const onItsOwnLine = /^[ \t]*\/\*! build-gates (bg1:[0-9a-f]{16}) \*\/[ \t]*$/gm;
const anywhere = /\/\*! build-gates (bg1:[0-9a-f]{16}) \*\//g;
const parseVariants = [['jsx'], ['typescript'], ['typescript', 'jsx']];

/**
 * The stamps in a module's code, from the comments Build Gates appended: only
 * comments, so the same text in a string or a template is not a stamp. The
 * code is parsed only when the text appears, which is rare. Code that no
 * variant parses, such as JSON, counts a stamp only on a line of its own, as
 * the compiler writes it.
 */
export function stampsIn(code) {
  if (typeof code !== 'string' || !mentionsStamp(code)) return [];
  for (const plugins of parseVariants) {
    let ast;
    try {
      ast = parse(code, {
        sourceType: 'unambiguous', plugins, errorRecovery: true,
        allowReturnOutsideFunction: true, allowAwaitOutsideFunction: true,
      });
    } catch {
      continue;
    }
    return ast.comments.filter(comment => comment.type === 'CommentBlock')
      .map(comment => commentText.exec(comment.value)?.[1]).filter(Boolean);
  }
  return [...code.matchAll(onItsOwnLine)].map(match => match[1]);
}

const isRecord = value => typeof value?.stamp === 'string' && Array.isArray(value.outputs)
  && typeof value.target === 'string' && typeof value.configDigest === 'string';

/**
 * What a parsed manifest records about compiled outputs: one entry for its own
 * target, if its build compiled a module, and one for each other target or
 * config whose outputs an earlier build left in the directory (issue #164).
 *
 * @returns {{ target: string, configDigest: string, stamp: string, outputs: string[] }[]}
 */
export function manifestRecords(value) {
  if (value?.tool !== 'build-gates' || value.schemaVersion !== 1) return [];
  return [value, ...(Array.isArray(value.others) ? value.others : [])].filter(isRecord)
    .map(({ target, configDigest, stamp, outputs }) => ({ target, configDigest, stamp, outputs }));
}

/** Whether `dir` holds a package.json that names a package, and not only a marker such as `{ "type": "module" }`. */
function isPackageRoot(dir) {
  try {
    return typeof JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')).name === 'string';
  } catch {
    return false;
  }
}

/**
 * A check for each module a build bundles. It returns undefined, `'own'` for
 * a module compiled for this build's target and config, by this build or by
 * one whose manifest or comment records the same stamp, or a BG302 error for
 * a module compiled for another target or config. A build that bundles an
 * `'own'` module records its stamp, so that provenance survives a rebundle. A module is from another build when it carries
 * another stamp's comment, or when a `build-gates.json` in its directory or
 * an ancestor, up to the nearest package.json with a name, lists it as an
 * output and records another stamp. One without a name, such as the
 * `{ "type": "module" }` a package puts beside each format's files, does not
 * end the search (#130).
 *
 * @param {{ target: string, configDigest: string }} resolution
 */
export function createProvenanceCheck(resolution) {
  const own = targetStamp(resolution);
  /** What each directory's manifest records of each output, or null; and whether it is a package's root. */
  const directories = new Map();

  function directory(dir) {
    let entry = directories.get(dir);
    if (!entry) {
      let manifest = null;
      const file = join(dir, DEFAULT_MANIFEST_FILE);
      if (existsSync(file)) {
        try {
          const records = manifestRecords(JSON.parse(readFileSync(file, 'utf8')));
          manifest = new Map();
          for (const record of records) {
            for (const output of record.outputs) {
              // Recorded for two targets when builds for both wrote it at the
              // same time: the one that is not this build's makes it fail.
              if (!manifest.has(output) || record.stamp !== own) manifest.set(output, { file, ...record });
            }
          }
        } catch {
          // Not a manifest Build Gates wrote.
        }
      }
      entry = { manifest, isPackage: isPackageRoot(dir) };
      directories.set(dir, entry);
    }
    return entry;
  }

  function fromManifest(file) {
    for (let dir = dirname(file); ; dir = dirname(dir)) {
      const { manifest, isPackage } = directory(dir);
      const record = manifest?.get(relative(dir, file).split(sep).join('/'));
      if (record) return record;
      if (isPackage || dirname(dir) === dir) return undefined;
    }
  }

  const mismatch = (file, detail) => new BuildGatesError(codes.MISMATCHED_OUTPUT,
    `this module was compiled by Build Gates ${detail}, but this build is for ${quoteName(resolution.target)}. ` +
    'Compile the library in this build instead: publish or link it with its env() calls in place.',
    { file });

  /**
   * @param {string} file the module's absolute path
   * @param {string} code its source as the host loaded it
   * @param {{ compiled?: boolean }} [module] whether this build compiled it.
   *   Then no stamp but its own in the text, a string included, means that no
   *   comment has another, without parsing the code again (issue #159).
   * @returns {undefined | 'own' | BuildGatesError}
   */
  function check(file, code, { compiled = false } = {}) {
    // The manifest first: it records the target and the config in clear, so
    // the error can say which differs. A comment holds only the digest.
    const record = fromManifest(file);
    if (record && record.stamp !== own) {
      const { target, configDigest } = record;
      const detail = target !== resolution.target
        ? `for ${quoteName(target)}`
        : `for ${quoteName(target)} under another config (${configDigest}, not ${resolution.configDigest})`;
      return mismatch(file, `${detail}, as ${record.file} records`);
    }
    if (compiled && [...code.matchAll(anywhere)].every(([, stamp]) => stamp === own)) return 'own';
    const stamps = stampsIn(code);
    const other = stamps.find(stamp => stamp !== own);
    if (other) return mismatch(file, `for another target or config (its stamp is ${other}, this build's is ${own})`);
    return record || stamps.length > 0 ? 'own' : undefined;
  }

  /** The stamp that the manifest which lists this module as an output records now, if there is one. */
  check.recordedStamp = file => fromManifest(file)?.stamp;

  /**
   * BG302 for a module a host restored from its cache although the library
   * has been compiled again since it was read (issue #133), so the manifest
   * on disk does not describe its code. Undefined for any other module.
   *
   * @param {string} file the module's absolute path
   * @param {string} code its source as the host has it
   * @param {{ readStamp?: string, unchanged: boolean }} module the recorded
   *   stamp when the module was read, and whether no loader changed its code
   */
  check.outdated = (file, code, { readStamp, unchanged }) => {
    const recorded = check.recordedStamp(file);
    // One recorded for another target fails the check itself.
    if (recorded !== undefined && recorded !== own) return undefined;
    // Without a record now, as while the library is being compiled again, what
    // it was when the host read it still holds.
    const outdated = readStamp !== undefined ? readStamp !== own
      // Read before the library had a manifest: compare the code itself.
      : recorded !== undefined && unchanged && withoutMark(code) !== withoutMark(readText(file));
    if (!outdated) return undefined;
    const since = recorded === undefined
      ? 'lost the build-gates.json that recorded it for another target or config'
      : `was compiled again for ${quoteName(resolution.target)}`;
    return new BuildGatesError(codes.MISMATCHED_OUTPUT,
      `the build restored this module from its cache, from before the library ${since}, so its code can be for ` +
      'another target. Delete the build cache, or restart the watch, and build again.', { file });
  };
  return check;
}

const withoutMark = text => text?.replace(/^\uFEFF/, '');
function readText(file) {
  try {
    return readFileSync(file, 'utf8');
  } catch {
    return undefined;
  }
}
