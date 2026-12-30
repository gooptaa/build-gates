import assert from 'node:assert/strict';
import fs, { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, describe, test } from 'node:test';

import {
  combineOutputs, createManifest, resolveBuildGates, serializeManifest, settleOutputs, targetStamp,
} from '../src/index.js';

const root = realpathSync(mkdtempSync(join(tmpdir(), 'build-gates-outputs-')));
after(() => rmSync(root, { recursive: true, force: true }));
writeFileSync(join(root, 'build-gates.config.cjs'), "module.exports = { environments: ['E0', 'E3'] };");
const resolve = target => resolveBuildGates({ cwd: root, env: {}, options: { target } });
const E3 = resolve('E3');
const E0 = resolve('E0');

let directories = 0;
const newManifest = () => join(root, `out${directories++}`, 'build-gates.json');
const readOutputs = file => JSON.parse(readFileSync(file, 'utf8')).outputs;
function write(file, resolution, stamped, names) {
  mkdirSync(dirname(file), { recursive: true });
  for (const name of names) writeFileSync(join(dirname(file), name), '');
  writeFileSync(file, serializeManifest(createManifest(resolution, stamped)));
}
/** A build up to its manifest's contents; `finish` writes its files, as a host does after generating them all. */
function generate(file, resolution, names, { compiled = true, fs } = {}) {
  const other = compiled ? [] : names;
  const source = serializeManifest(createManifest(resolution,
    combineOutputs(file, resolution, { compiled: compiled ? names : [], other, fs })));
  return {
    source,
    write(text = source) {
      mkdirSync(dirname(file), { recursive: true });
      for (const name of names) writeFileSync(join(dirname(file), name), '');
      writeFileSync(file, text);
    },
    settle: () => settleOutputs(file, source, { compiled: compiled ? names : [], other, fs }),
    finish() { this.write(); this.settle(); },
  };
}
const build = (file, resolution, names, options) => generate(file, resolution, names, options).finish();

describe('outputs of builds that share a manifest (#129)', () => {
  test('a second build for the same target keeps the first one\'s outputs', () => {
    const file = newManifest();
    build(file, E3, ['lib.mjs']);
    build(file, E3, ['lib.cjs']);
    assert.deepEqual(readOutputs(file), ['lib.cjs', 'lib.mjs']);
  });

  test('a manifest from another process counts, not only builds in this one', () => {
    const file = newManifest();
    write(file, E3, { stamp: targetStamp(E3), outputs: ['lib.mjs'] }, ['lib.mjs']);
    build(file, E3, ['lib.cjs']);
    assert.deepEqual(readOutputs(file), ['lib.cjs', 'lib.mjs']);
  });

  test('a build for another target replaces the manifest', () => {
    const file = newManifest();
    build(file, E3, ['lib.mjs']);
    build(file, E0, ['lib.cjs']);
    const manifest = JSON.parse(readFileSync(file, 'utf8'));
    assert.deepEqual([manifest.target, manifest.stamp, manifest.outputs], ['E0', targetStamp(E0), ['lib.cjs']]);
  });

  test('a manifest another process wrote for another target invalidates what this one wrote before', () => {
    const file = newManifest();
    build(file, E3, ['first.js']);
    // Another process: this one's records do not see it.
    write(file, E0, { stamp: targetStamp(E0), outputs: ['first.js'] }, ['first.js']);
    build(file, E3, ['second.js']);
    assert.deepEqual(readOutputs(file), ['second.js']);
  });

  test('parallel builds list each other\'s outputs over a manifest for another target', () => {
    const file = newManifest();
    build(file, E0, ['old.js']);
    const [first, second] = [generate(file, E3, ['lib.mjs']), generate(file, E3, ['lib.cjs'])];
    second.finish();
    first.finish();
    assert.deepEqual(readOutputs(file), ['lib.cjs', 'lib.mjs']);
  });

  test('outputs that no longer exist are dropped', () => {
    const file = newManifest();
    build(file, E3, ['lib-old.mjs']);
    rmSync(join(dirname(file), 'lib-old.mjs'));
    build(file, E3, ['lib-new.mjs']);
    assert.deepEqual(readOutputs(file), ['lib-new.mjs']);
  });

  test('parallel builds list each other\'s outputs whichever writes last', () => {
    const file = newManifest();
    const [first, second] = [generate(file, E3, ['lib.mjs']), generate(file, E3, ['lib.cjs'])];
    second.finish();
    first.finish();
    assert.deepEqual(readOutputs(file), ['lib.cjs', 'lib.mjs']);
  });

  test('the last build to finish repairs a manifest that overlapping writes garbled', () => {
    const file = newManifest();
    const [first, second] = [generate(file, E3, ['lib.mjs']), generate(file, E3, ['lib.cjs'])];
    first.finish();
    second.write(`${second.source}"trailing"\n}\n`);
    second.settle();
    assert.deepEqual(readOutputs(file), ['lib.cjs', 'lib.mjs']);
  });

  test('a slower build does not bring back an output that another one replaced without compiled code', () => {
    const file = newManifest();
    build(file, E3, ['first.js']);
    const slow = generate(file, E3, ['second.js']);
    build(file, E3, ['first.js'], { compiled: false });
    slow.finish();
    assert.deepEqual(readOutputs(file), ['second.js']);
    build(file, E3, ['first.js']);
    assert.deepEqual(readOutputs(file), ['first.js', 'second.js']);
  });

  test('a build that fails before it writes records nothing', () => {
    const file = newManifest();
    build(file, E0, ['first.js']);
    generate(file, E3, ['first.js']); // Never written.
    build(file, E3, ['second.js']);
    assert.deepEqual(readOutputs(file), ['second.js']);
  });

  test('a build that compiled nothing keeps the record, except for files it replaced', () => {
    const file = newManifest();
    build(file, E3, ['a.mjs', 'b.mjs']);
    build(file, E3, ['b.mjs', 'plain.mjs'], { compiled: false });
    assert.deepEqual(readOutputs(file), ['a.mjs']);
  });

  test('a build that compiled nothing records nothing on its own', () => {
    const file = newManifest();
    assert.deepEqual(combineOutputs(file, E3, { compiled: [], other: ['plain.mjs'] }), {});
  });

  test('settling leaves a file alone that is not this build\'s manifest', () => {
    const file = newManifest();
    const own = generate(file, E3, ['lib.mjs']);
    own.finish();
    const others = serializeManifest(createManifest(E0, { stamp: targetStamp(E0), outputs: ['lib.mjs'] }));
    for (const text of ['{"name":"mine"}', others]) {
      writeFileSync(file, text);
      own.settle();
      assert.equal(readFileSync(file, 'utf8'), text);
    }
    rmSync(file);
    own.settle();
    assert.equal(existsSync(file), false);
  });

  /** A file system of its own at the same paths: `move` maps a path to where its files are. */
  const separate = move => Object.fromEntries(['existsSync', 'readFileSync', 'writeFileSync', 'statSync']
    .map(name => [name, (path, ...rest) => fs[name](move(path), ...rest)]));

  test('records of separate file systems with the same paths do not mix', () => {
    const file = newManifest();
    const moved = newManifest();
    const other = separate(path => path.replace(dirname(file), dirname(moved)));
    build(file, E3, ['a.js']);
    mkdirSync(dirname(moved), { recursive: true });
    for (const name of ['a.js', 'b.js']) writeFileSync(join(dirname(moved), name), '');
    const source = serializeManifest(createManifest(E3, combineOutputs(file, E3, { compiled: ['b.js'], fs: other })));
    other.writeFileSync(file, source);
    settleOutputs(file, source, { compiled: ['b.js'], fs: other });
    assert.deepEqual(readOutputs(moved), ['b.js']);
    assert.deepEqual(readOutputs(file), ['a.js']);
  });

  test('objects for the same disk share their records', () => {
    const file = newManifest();
    const same = separate(path => path);
    const [first, second] = [generate(file, E3, ['a.js']), generate(file, E3, ['b.js'], { fs: same })];
    first.finish();
    second.finish();
    assert.deepEqual(readOutputs(file), ['a.js', 'b.js']);
  });

  test('a host file system without the needed methods lists only the build\'s own outputs', () => {
    const file = newManifest();
    build(file, E3, ['lib.mjs']);
    build(file, E3, ['lib.cjs'], { fs: {} });
    assert.deepEqual(readOutputs(file), ['lib.cjs']);
  });
});
