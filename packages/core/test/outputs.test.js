import assert from 'node:assert/strict';
import fs, { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, describe, test } from 'node:test';

import {
  beginOutputs, combineOutputs, createManifest, createProvenanceCheck, resolveBuildGates, serializeManifest, settleOutputs, settlePromised, targetStamp,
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
  const began = beginOutputs(file, fs);
  const source = serializeManifest(createManifest(resolution,
    combineOutputs(file, resolution, { compiled: compiled ? names : [], other, fs })));
  return {
    source,
    write(text = source) {
      mkdirSync(dirname(file), { recursive: true });
      for (const name of names) writeFileSync(join(dirname(file), name), '');
      writeFileSync(file, text);
    },
    settle: () => settleOutputs(file, source, { compiled: compiled ? names : [], other, began, fs }),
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

  const readOthers = file => (JSON.parse(readFileSync(file, 'utf8')).others ?? []).map(({ target, outputs }) => [target, outputs]);

  test('a build for another target keeps the record of the files it leaves (#164)', () => {
    const file = newManifest();
    build(file, E3, ['lib.mjs', 'gone.mjs']);
    rmSync(join(dirname(file), 'gone.mjs'));
    build(file, E0, ['lib.cjs']);
    assert.deepEqual([readOutputs(file), readOthers(file)], [['lib.cjs'], [['E3', ['lib.mjs']]]]);
    // Its own target's next build lists it as its own again.
    build(file, E3, ['more.mjs']);
    assert.deepEqual([readOutputs(file), readOthers(file)], [['lib.mjs', 'more.mjs'], [['E0', ['lib.cjs']]]]);
    // A file written for this target, or without compiled code, is no longer the other's.
    build(file, E3, ['lib.cjs']);
    assert.deepEqual([readOutputs(file), readOthers(file)], [['lib.cjs', 'lib.mjs', 'more.mjs'], []]);
    build(file, E0, ['lib.mjs', 'lib.cjs', 'more.mjs'], { compiled: false });
    assert.deepEqual([readOutputs(file), readOthers(file)], [undefined, []]);
  });

  test('the record of another target\'s files survives another process, and a build that compiled nothing', () => {
    const file = newManifest();
    write(file, E3, { stamp: targetStamp(E3), outputs: ['lib.mjs'] }, ['lib.mjs']);
    build(file, E0, ['plain.js'], { compiled: false });
    assert.deepEqual([readOutputs(file), readOthers(file)], [undefined, [['E3', ['lib.mjs']]]]);
    // As another process reads it.
    const others = JSON.parse(readFileSync(file, 'utf8')).others;
    const elsewhere = newManifest();
    write(elsewhere, E0, { others }, ['lib.mjs']);
    build(elsewhere, E0, ['lib.cjs']);
    assert.deepEqual([readOutputs(elsewhere), readOthers(elsewhere)], [['lib.cjs'], [['E3', ['lib.mjs']]]]);
  });

  test('parallel builds for two targets record both, whichever settles last', () => {
    for (const order of [[0, 1], [1, 0]]) {
      for (const writeAllFirst of [false, true]) {
        const file = newManifest();
        const builds = [generate(file, E3, ['lib.mjs']), generate(file, E0, ['lib.cjs'])];
        if (writeAllFirst) for (const index of order) builds[index].write();
        for (const index of order) builds[index][writeAllFirst ? 'settle' : 'finish']();
        const manifest = JSON.parse(readFileSync(file, 'utf8'));
        assert.deepEqual([[manifest.target, manifest.outputs], ...readOthers(file)].sort(), [['E0', ['lib.cjs']], ['E3', ['lib.mjs']]]);
      }
    }
  });

  test('builds whose caller writes their files list each other\'s, before they exist (#165)', () => {
    const file = newManifest();
    const [esm, cjs] = [{}, {}];
    const promise = (key, resolution, compiled) => combineOutputs(file, resolution,
      { compiled, promise: { build: key, manifest: createManifest(resolution) } });
    assert.deepEqual(promise(esm, E3, ['lib.mjs']).outputs, ['lib.mjs']);
    assert.deepEqual(promise(cjs, E3, ['lib.cjs']).outputs, ['lib.cjs', 'lib.mjs']);
    // Generated again when its caller reads it.
    assert.deepEqual(promise(esm, E3, ['lib.mjs']).outputs, ['lib.cjs', 'lib.mjs']);
    // A rebuild replaces its own names, and another target's are kept apart.
    assert.deepEqual(promise(esm, E3, ['lib-2.mjs']).outputs, ['lib-2.mjs', 'lib.cjs']);
    const mixed = promise(cjs, E0, ['lib.cjs']);
    assert.deepEqual([mixed.outputs, mixed.others.map(({ target, outputs }) => [target, outputs])], [['lib.cjs'], [['E3', ['lib-2.mjs']]]]);
    // A build that writes its own files lists only those that the caller has written.
    build(file, E3, ['own.js']);
    assert.deepEqual([readOutputs(file), readOthers(file)], [['own.js'], []]);
    writeFileSync(join(dirname(file), 'lib-2.mjs'), '');
    build(file, E3, ['own.js']);
    assert.deepEqual(readOutputs(file), ['lib-2.mjs', 'own.js']);
  });

  test('a build only for its result changes no record of the files on disk', () => {
    const file = newManifest();
    build(file, E3, ['lib.js']);
    const before = readFileSync(file, 'utf8');
    combineOutputs(file, E0, { compiled: ['lib.js'], promise: { build: {}, manifest: createManifest(E0) } });
    settlePromised();
    assert.equal(readFileSync(file, 'utf8'), before);
    build(file, E3, ['more.js']);
    assert.deepEqual([readOutputs(file), readOthers(file)], [['lib.js', 'more.js'], []]);
  });

  /** For each target, whether a build for it can bundle `name` from beside this manifest. */
  const accepts = (file, name) => [E3, E0].map(resolution =>
    createProvenanceCheck(resolution)(join(dirname(file), name), 'plain;') === 'own');

  test('two targets that promise one name: the contents decide, and when they cannot, neither accepts it (#170)', () => {
    for (const change of ['', '// changed by the caller']) {
      for (const lastWritten of [0, 1]) {
        const file = newManifest();
        mkdirSync(dirname(file), { recursive: true });
        const builds = [E3, E0].map(resolution => {
          const contents = Buffer.from(`code for ${resolution.target}`);
          const promise = { build: {}, manifest: createManifest(resolution), contents: new Map([['lib.js', contents]]) };
          const generate = () => serializeManifest(createManifest(resolution, combineOutputs(file, resolution, { compiled: ['lib.js'], promise })));
          generate();
          return { contents, generate };
        });
        for (const index of [1 - lastWritten, lastWritten]) {
          writeFileSync(join(dirname(file), 'lib.js'), builds[index].contents + change);
          writeFileSync(file, builds[index].generate());
        }
        settlePromised();
        assert.deepEqual(accepts(file, 'lib.js'), change ? [false, false] : [lastWritten === 0, lastWritten === 1]);
      }
    }
  });

  test('overlapping builds for two targets that write one name: neither target accepts it, whichever settles last (#170)', () => {
    for (const order of [[0, 1], [1, 0]]) {
      const file = newManifest();
      const builds = [generate(file, E3, ['lib.js']), generate(file, E0, ['lib.js'])];
      for (const index of order) builds[index].write();
      for (const index of [...order].reverse()) builds[index].settle();
      assert.deepEqual(accepts(file, 'lib.js'), [false, false]);
      // One after the other is not an overlap.
      build(file, E3, ['lib.js']);
      assert.deepEqual(accepts(file, 'lib.js'), [true, false]);
      build(file, E0, ['lib.js']);
      assert.deepEqual(accepts(file, 'lib.js'), [false, true]);
    }
  });

  test('one build after another that promise one name: the later one has it (#170)', () => {
    const file = newManifest();
    mkdirSync(dirname(file), { recursive: true });
    for (const resolution of [E3, E0, E3]) {
      const promise = { build: {}, manifest: createManifest(resolution) };
      writeFileSync(file, serializeManifest(createManifest(resolution, combineOutputs(file, resolution, { compiled: ['lib.js'], promise }))));
      writeFileSync(join(dirname(file), 'lib.js'), `${directories++} ${resolution.target} changed by the caller`);
      settlePromised();
      assert.deepEqual(accepts(file, 'lib.js'), [resolution === E3, resolution === E0]);
    }
  });

  test('one process after another that builds one name for two targets: the later one has it (#170)', () => {
    const file = newManifest();
    write(file, E3, { stamp: targetStamp(E3), outputs: ['lib.js'] }, ['lib.js']);
    build(file, E0, ['lib.js']);
    assert.deepEqual([readOutputs(file), readOthers(file)], [['lib.js'], []]);
  });

  test('a promise its caller has not written yet outlives another build of the name (#170)', () => {
    for (const change of ['', '// changed by the caller']) {
      const file = newManifest();
      const contents = Buffer.from('code for E3');
      const promise = { build: {}, manifest: createManifest(E3), contents: new Map([['lib.js', contents]]) };
      const source = () => serializeManifest(createManifest(E3, combineOutputs(file, E3, { compiled: ['lib.js'], promise })));
      source();
      build(file, E0, ['lib.js']);
      assert.deepEqual(accepts(file, 'lib.js'), [false, true], 'before the caller writes');
      writeFileSync(join(dirname(file), 'lib.js'), contents + change);
      writeFileSync(file, source());
      settlePromised();
      // Contents that are not what esbuild returned can be from either.
      assert.deepEqual(accepts(file, 'lib.js'), [!change, false], 'after');
    }
  });

  test('a caller that writes between another build and its completion hook keeps its name (#170)', () => {
    const file = newManifest();
    const contents = Buffer.from('code for E3');
    const promise = { build: {}, manifest: createManifest(E3), contents: new Map([['lib.js', contents]]) };
    combineOutputs(file, E3, { compiled: ['lib.js'], promise });
    const other = generate(file, E0, ['lib.js']);
    other.write();
    writeFileSync(join(dirname(file), 'lib.js'), contents);
    other.settle();
    assert.deepEqual(accepts(file, 'lib.js'), [true, false]);
  });

  test('a rebuild with other file names: every result its caller writes is recorded (#170)', () => {
    const file = newManifest();
    mkdirSync(dirname(file), { recursive: true });
    const context = {};
    const results = ['lib-old.js', 'lib-new.js', 'lib-unwritten.js'].map(name => {
      const promise = { build: context, manifest: createManifest(E3) };
      return { name, source: serializeManifest(createManifest(E3, combineOutputs(file, E3, { compiled: [name], promise }))) };
    });
    for (const { name, source } of results.slice(0, 2)) {
      writeFileSync(join(dirname(file), name), `code in ${name}`);
      writeFileSync(file, source);
    }
    settlePromised();
    assert.deepEqual(readOutputs(file), ['lib-new.js', 'lib-old.js']);
  });

  test('another process that replaced a promised output keeps it when a build here notices first (#170)', () => {
    const file = newManifest();
    mkdirSync(dirname(file), { recursive: true });
    const promise = { build: {}, manifest: createManifest(E3), contents: new Map([['lib.js', Buffer.from('code for E3')]]) };
    const source = serializeManifest(createManifest(E3, combineOutputs(file, E3, { compiled: ['lib.js'], promise })));
    writeFileSync(join(dirname(file), 'lib.js'), 'code for E3');
    writeFileSync(file, source);
    writeFileSync(join(dirname(file), 'lib.js'), 'code for E0');
    writeFileSync(file, serializeManifest(createManifest(E0, { stamp: targetStamp(E0), outputs: ['lib.js'] })));
    build(file, E3, ['more.js']);
    settlePromised();
    assert.deepEqual([accepts(file, 'lib.js'), accepts(file, 'more.js')], [[false, true], [true, false]]);
  });

  test('a rebuild for another config: whichever result its caller writes decides (#170)', () => {
    for (const change of ['', '// changed by the caller']) {
      for (const written of [0, 1]) {
        const file = newManifest();
        mkdirSync(dirname(file), { recursive: true });
        const context = {};
        const results = [E3, E0].map(resolution => {
          const contents = Buffer.from(`code for ${resolution.target}`);
          const promise = { build: context, manifest: createManifest(resolution), contents: new Map([['lib.js', contents]]) };
          const generate = () => serializeManifest(createManifest(resolution, combineOutputs(file, resolution, { compiled: ['lib.js'], promise })));
          generate();
          return { contents, generate };
        });
        const source = results[written].generate();
        // Only looked at: it must not count as the latest again.
        results[1 - written].generate();
        writeFileSync(join(dirname(file), 'lib.js'), results[written].contents + change);
        writeFileSync(file, source);
        settlePromised();
        assert.deepEqual(accepts(file, 'lib.js'), change ? [false, false] : [written === 0, written === 1]);
      }
    }
  });

  test('another process that replaced a promised output has the last word (#170)', () => {
    const file = newManifest();
    mkdirSync(dirname(file), { recursive: true });
    const promise = { build: {}, manifest: createManifest(E3), contents: new Map([['lib.js', Buffer.from('code for E3')]]) };
    const source = serializeManifest(createManifest(E3, combineOutputs(file, E3, { compiled: ['lib.js'], promise })));
    writeFileSync(join(dirname(file), 'lib.js'), 'code for E3');
    writeFileSync(file, source);
    writeFileSync(join(dirname(file), 'lib.js'), 'code for E0');
    writeFileSync(file, serializeManifest(createManifest(E0, { stamp: targetStamp(E0), outputs: ['lib.js'] })));
    settlePromised();
    assert.deepEqual(accepts(file, 'lib.js'), [false, true]);
  });

  /** A build whose caller writes its files, as tsup does. */
  const byCaller = (file, resolution, name, { compiled = true, text = `code for ${resolution.target}` } = {}) => {
    const promise = { build: {}, manifest: createManifest(resolution), contents: new Map([[name, Buffer.from(text)]]) };
    const source = serializeManifest(createManifest(resolution,
      combineOutputs(file, resolution, { compiled: compiled ? [name] : [], other: compiled ? [] : [name], promise })));
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(join(dirname(file), name), text);
    writeFileSync(file, source);
  };
  /** A build in another process, which wrote these names for this target and dropped the rest. */
  const elsewhere = (file, resolution, records, name, text = `other code for ${resolution.target}`) => {
    writeFileSync(join(dirname(file), name), text);
    writeFileSync(file, serializeManifest(createManifest(resolution, records)));
  };

  test('a promise whose file something else has replaced does not hide the newer record (#179)', () => {
    // A build here replaced it.
    let file = newManifest();
    byCaller(file, E0, 'lib.mjs', { compiled: false, text: 'no gates' });
    build(file, E3, ['lib.mjs']);
    byCaller(file, E0, 'lib.cjs');
    assert.deepEqual([accepts(file, 'lib.mjs'), accepts(file, 'lib.cjs')], [[true, false], [false, true]]);

    // Another process did, and the next build is for either target.
    for (const next of [E3, E0]) {
      file = newManifest();
      byCaller(file, E0, 'lib.mjs');
      elsewhere(file, E3, { stamp: targetStamp(E3), outputs: ['lib.mjs'] }, 'lib.mjs');
      byCaller(file, next, 'lib.cjs');
      assert.equal(accepts(file, 'lib.mjs')[1], false, 'the caller may write it again, but E3 has it now');
      settlePromised();
      assert.deepEqual(accepts(file, 'lib.mjs'), [true, false]);
    }
  });

  test('a promise joins the record of an earlier build until its caller has written (#179)', () => {
    const file = newManifest();
    write(file, E0, { stamp: targetStamp(E0), outputs: ['lib.cjs', 'lib.mjs'] }, ['lib.cjs', 'lib.mjs']);
    const [esm, cjs] = ['lib.mjs', 'lib.cjs'].map(name => ({ build: {}, manifest: createManifest(E3), contents: new Map([[name, Buffer.from('new')]]) }));
    combineOutputs(file, E3, { compiled: ['lib.mjs'], promise: esm });
    const source = serializeManifest(createManifest(E3, combineOutputs(file, E3, { compiled: ['lib.cjs'], promise: cjs })));
    assert.deepEqual([accepts(file, 'lib.mjs'), JSON.parse(source).outputs], [[false, true], ['lib.cjs', 'lib.mjs']]);
    // The caller may never write lib.mjs: until it does, either target's build fails.
    writeFileSync(file, source);
    assert.deepEqual(accepts(file, 'lib.mjs'), [false, false]);
    for (const name of ['lib.mjs', 'lib.cjs']) writeFileSync(join(dirname(file), name), 'new, changed by the caller');
    settlePromised();
    assert.deepEqual([readOutputs(file), readOthers(file)], [['lib.cjs', 'lib.mjs'], []]);
  });

  test('another process that writes the same manifest again after it replaced a file is noticed (#179)', () => {
    // The manifest is the same text as one that a build here wrote, or left to its caller.
    for (const first of [build, (file, resolution, [name]) => byCaller(file, resolution, name)]) {
      const file = newManifest();
      first(file, E3, ['lib.js']);
      const text = readFileSync(file, 'utf8');
      byCaller(file, E3, 'lib.js', { compiled: false, text: 'no gates' });
      writeFileSync(join(dirname(file), 'lib.js'), 'other code for E3');
      rmSync(file);
      writeFileSync(file, text);
      byCaller(file, E0, 'more.js');
      assert.equal(accepts(file, 'lib.js')[1], false);
    }
  });

  test('a file that another process replaced without compiled code loses its record here (#180)', () => {
    const file = newManifest();
    build(file, E3, ['lib.mjs', 'kept.mjs']);
    elsewhere(file, E3, { stamp: targetStamp(E3), outputs: ['kept.mjs'] }, 'lib.mjs', 'no gates');
    build(file, E3, ['second.mjs']);
    assert.deepEqual([readOutputs(file), readOthers(file)], [['kept.mjs', 'second.mjs'], []]);
    // One that it doesn't list and left alone keeps it: it may not have seen it.
    elsewhere(file, E3, { stamp: targetStamp(E3), outputs: ['third.mjs'] }, 'third.mjs');
    build(file, E3, ['fourth.mjs']);
    assert.deepEqual(readOutputs(file), ['fourth.mjs', 'kept.mjs', 'second.mjs', 'third.mjs']);
  });

  test('another process that built for another target at the same time does not hide what it left alone (#167)', () => {
    const file = newManifest();
    build(file, E3, ['kept.js', 'replaced.js']);
    // It read the manifest before this build wrote it, so it lists only its own.
    elsewhere(file, E0, { stamp: targetStamp(E0), outputs: ['theirs.js'] }, 'theirs.js');
    writeFileSync(join(dirname(file), 'replaced.js'), 'no gates');
    build(file, E0, ['next.js']);
    assert.deepEqual([readOutputs(file), readOthers(file)], [['next.js', 'theirs.js'], [['E3', ['kept.js']]]]);
    assert.deepEqual(accepts(file, 'kept.js'), [true, false]);
  });

  test('the end of the process repairs manifests that callers wrote over each other', () => {
    const garble = (long, short) => short + long.slice(short.length);
    for (const last of [(long, short) => short, garble]) {
      const file = newManifest();
      mkdirSync(dirname(file), { recursive: true });
      const texts = ['a.js', 'b.js', 'c.js'].map(name => {
        const promise = { build: {}, manifest: createManifest(E3) };
        return serializeManifest(createManifest(E3, combineOutputs(file, E3, { compiled: [name], promise })));
      });
      for (const name of ['a.js', 'b.js', 'c.js']) writeFileSync(join(dirname(file), name), '');
      writeFileSync(file, last(texts[2], texts[0]));
      settlePromised();
      assert.deepEqual(readOutputs(file), ['a.js', 'b.js', 'c.js']);
    }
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

  test('another process builds what a failed build here was to write: its record counts (#167)', () => {
    const file = newManifest();
    mkdirSync(dirname(file), { recursive: true });
    generate(file, E3, ['lib.js']); // It fails before it writes anything.
    write(file, E3, { stamp: targetStamp(E3), outputs: ['lib.js'] }, ['lib.js']);
    build(file, E0, ['more.js']);
    assert.deepEqual(accepts(file, 'lib.js'), [true, false]);
  });

  test('objects for the same disk share their records', () => {
    const file = newManifest();
    const same = separate(path => path);
    const [first, second] = [generate(file, E3, ['a.js']), generate(file, E3, ['b.js'], { fs: same })];
    first.finish();
    second.finish();
    assert.deepEqual(readOutputs(file), ['a.js', 'b.js']);
  });

  test('a build that writes the manifest while another looks for its state loses no output', () => {
    const lost = [];
    for (let last = 1; last <= 12; last++) {
      const file = newManifest();
      build(file, E3, ['a.js']);
      const other = generate(file, E3, ['c.js']);
      const partly = readFileSync(file, 'utf8');
      let calls = 0;
      const same = separate(path => path);
      const { statSync } = same;
      same.statSync = path => {
        const stats = statSync(path);
        // The other build has opened the file and not written it yet.
        if (path === file && ++calls === last) writeFileSync(file, '');
        return stats;
      };
      generate(file, E3, ['b.js'], { fs: same }).finish();
      if (last % 2) writeFileSync(file, partly);
      other.finish();
      if (readOutputs(file).join() !== 'a.js,b.js,c.js') lost.push([last, readOutputs(file)]);
    }
    assert.deepEqual(lost, []);
  });

  test('a manifest that another process removes at any point does not break the build', () => {
    for (let last = 1; last <= 12; last++) {
      const file = newManifest();
      build(file, E3, ['a.js']);
      let calls = 0;
      const same = separate(path => path);
      const { statSync } = same;
      same.statSync = path => {
        const stats = statSync(path);
        if (path === file && ++calls === last) rmSync(file);
        return stats;
      };
      generate(file, E3, ['b.js'], { fs: same }).finish();
    }
  });

  test('a host file system without the needed methods lists only the build\'s own outputs', () => {
    const file = newManifest();
    build(file, E3, ['lib.mjs']);
    build(file, E3, ['lib.cjs'], { fs: {} });
    assert.deepEqual(readOutputs(file), ['lib.cjs']);
  });
});
