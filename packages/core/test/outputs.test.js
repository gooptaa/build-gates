import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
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
/** A whole build: combine, write the files, settle. */
function build(file, resolution, names, { compiled = true } = {}) {
  write(file, resolution, combineOutputs(file, resolution, compiled ? { compiled: names } : { compiled: [], other: names }), names);
  settleOutputs(file, resolution);
}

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
    write(file, E0, { stamp: targetStamp(E0), outputs: ['old.js'] }, ['old.js']);
    const first = combineOutputs(file, E3, { compiled: ['lib.mjs'] });
    const second = combineOutputs(file, E3, { compiled: ['lib.cjs'] });
    write(file, E3, second, ['lib.cjs']);
    write(file, E3, first, ['lib.mjs']);
    settleOutputs(file, E3);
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
    const first = combineOutputs(file, E3, { compiled: ['lib.mjs'] });
    const second = combineOutputs(file, E3, { compiled: ['lib.cjs'] });
    assert.deepEqual([first.outputs, second.outputs], [['lib.mjs'], ['lib.cjs']]);
    write(file, E3, second, ['lib.cjs']);
    settleOutputs(file, E3);
    write(file, E3, first, ['lib.mjs']);
    settleOutputs(file, E3);
    assert.deepEqual(readOutputs(file), ['lib.cjs', 'lib.mjs']);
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
    build(file, E3, ['lib.mjs']);
    writeFileSync(file, '{"name":"mine"}');
    settleOutputs(file, E3);
    assert.equal(readFileSync(file, 'utf8'), '{"name":"mine"}');
    rmSync(file);
    settleOutputs(file, E3);
    assert.equal(existsSync(file), false);
  });

  test('a host file system without the needed methods lists only the build\'s own outputs', () => {
    const file = newManifest();
    build(file, E3, ['lib.mjs']);
    assert.deepEqual(combineOutputs(file, E3, { compiled: ['lib.cjs'], fs: {} }).outputs, ['lib.cjs']);
    settleOutputs(file, E3, { fs: {} });
    assert.deepEqual(readOutputs(file), ['lib.mjs']);
  });
});
