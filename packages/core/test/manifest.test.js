import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, sep } from 'node:path';
import { after, describe, test } from 'node:test';

import {
  DEFAULT_MANIFEST_FILE, coreVersion, createManifest, createProvenanceCheck, parseManifestOption, resolveBuildGates,
  serializeManifest, stampComment, stampsIn, targetStamp, transform,
} from '../src/index.js';

const root = realpathSync(mkdtempSync(join(tmpdir(), 'build-gates-manifest-')));
after(() => rmSync(root, { recursive: true, force: true }));
writeFileSync(join(root, 'build-gates.config.cjs'), "module.exports = { environments: ['E0', 'E3'] };");
const resolution = resolveBuildGates({ cwd: root, env: {}, options: { target: 'E3' } });

describe('createManifest', () => {
  test('names the target, environments, config digest, and compiler version', () => {
    assert.deepEqual(createManifest(resolution), {
      tool: 'build-gates', schemaVersion: 1, target: 'E3', environments: ['E0', 'E3'],
      configDigest: resolution.configDigest, compilerVersion: coreVersion,
    });
    assert.match(resolution.configDigest, /^sha256:[0-9a-f]{64}$/);
    assert.equal(createManifest(resolution, { sourceRevision: 'abc123' }).sourceRevision, 'abc123');
    assert.throws(() => createManifest(resolution, { sourceRevision: '' }), TypeError);
  });

  test('is byte for byte unchanged for a config without groups', () => {
    assert.equal(serializeManifest(createManifest(resolution)), `{
  "tool": "build-gates",
  "schemaVersion": 1,
  "target": "E3",
  "environments": [
    "E0",
    "E3"
  ],
  "configDigest": "sha256:ddeae8d87e13f43fca9371f644fc201ac0cbfb36e609d599a77dd6f088624ff6",
  "compilerVersion": "${coreVersion}"
}
`);
  });

  test('adds groups after the environments when the config has them', () => {
    const dir = join(root, 'grouped');
    mkdirSync(dir);
    writeFileSync(join(dir, 'build-gates.config.cjs'),
      "module.exports = { environments: ['DEV', 'E3-A', 'E3-B'], groups: { E3: ['E3-B', 'E3-A'] } };");
    const grouped = resolveBuildGates({ cwd: dir, env: {}, options: { target: 'E3-A' } });
    const manifest = createManifest(grouped);
    assert.deepEqual(Object.keys(manifest),
      ['tool', 'schemaVersion', 'target', 'environments', 'groups', 'configDigest', 'compilerVersion']);
    assert.deepEqual(manifest.groups, { E3: ['E3-B', 'E3-A'] });
    assert.ok(!Object.isFrozen(manifest.groups.E3));
    assert.notEqual(manifest.configDigest, resolution.configDigest);
  });

  test('records the sources that named another target (#63)', () => {
    const overridden = resolveBuildGates({
      cwd: root, options: { target: 'E3' }, env: { BUILD_GATES_TARGET: 'E0', BUILD_GATES_CLI_TARGET: 'E0' },
    });
    const manifest = createManifest(overridden);
    assert.deepEqual(Object.keys(manifest),
      ['tool', 'schemaVersion', 'target', 'targetSource', 'overridden', 'environments', 'configDigest', 'compilerVersion']);
    assert.equal(manifest.target, 'E0');
    assert.equal(manifest.targetSource, 'cli');
    // Only sources with another target: the environment agreed with the decision.
    assert.deepEqual(manifest.overridden, [{ source: 'option', target: 'E3' }]);
    // A source that agrees adds nothing.
    const agreeing = resolveBuildGates({ cwd: root, options: { target: 'E3' }, env: { BUILD_GATES_TARGET: 'E3' } });
    assert.equal(serializeManifest(createManifest(agreeing)), serializeManifest(createManifest(resolution)));
  });

  test('records the config path relative to the working directory, in posix form (#81)', () => {
    const located = { ...resolution, configFile: join(sep, 'work', 'build-gates.config.js') };
    const manifest = createManifest(located, { cwd: join(sep, 'work', 'projects', 'app') });
    assert.equal(manifest.configFile, '../../build-gates.config.js');
    assert.deepEqual(Object.keys(manifest),
      ['tool', 'schemaVersion', 'target', 'environments', 'configDigest', 'configFile', 'compilerVersion']);
    assert.equal(createManifest(located, { cwd: join(sep, 'work') }).configFile, 'build-gates.config.js');
    // Without a working directory, as before.
    assert.equal(createManifest(located).configFile, undefined);
  });

  test('serializes to the same bytes for the same inputs', () => {
    const text = serializeManifest(createManifest(resolution));
    assert.equal(text, serializeManifest(createManifest(resolution)));
    assert.ok(text.endsWith('}\n'));
    assert.deepEqual(JSON.parse(text), createManifest(resolution));
  });
});

describe('parseManifestOption', () => {
  test('accepts true, a file name, or an object', () => {
    // On by default from ADR 0016; implicit, so a host without an output
    // directory skips it.
    assert.deepEqual(parseManifestOption(undefined), { fileName: DEFAULT_MANIFEST_FILE, implicit: true });
    assert.equal(parseManifestOption(false), undefined);
    assert.deepEqual(parseManifestOption(true), { fileName: DEFAULT_MANIFEST_FILE });
    assert.deepEqual(parseManifestOption('meta/target.json'), { fileName: 'meta/target.json' });
    assert.deepEqual(parseManifestOption({ sourceRevision: 'abc' }),
      { fileName: DEFAULT_MANIFEST_FILE, sourceRevision: 'abc' });
  });

  test('rejects names outside the output directory and malformed values', () => {
    for (const bad of ['', '/abs.json', '../up.json', 'a/../../b.json', 'a//b.json', 1, null, [],
      { fileName: 2 }, { sourceRevision: '' }, { other: 1 }]) {
      assert.throws(() => parseManifestOption(bad), TypeError, JSON.stringify(bad));
    }
  });
});

describe('provenance (ADR 0016)', () => {
  const other = resolveBuildGates({ cwd: root, env: {}, options: { target: 'E0' } });
  const stamp = targetStamp(resolution);

  test('the stamp depends on the target and the config digest only', () => {
    assert.match(stamp, /^bg1:[0-9a-f]{16}$/);
    assert.equal(targetStamp({ target: 'E3', configDigest: resolution.configDigest }), stamp);
    assert.notEqual(targetStamp(other), stamp);
    assert.notEqual(targetStamp({ target: 'E3', configDigest: 'sha256:other' }), stamp);
  });

  test('a manifest records the stamp and sorted outputs only when given them', () => {
    assert.equal('stamp' in createManifest(resolution), false);
    const manifest = createManifest(resolution, { stamp, outputs: ['b.js', 'a.js', 'b.js'] });
    assert.equal(manifest.stamp, stamp);
    assert.deepEqual(manifest.outputs, ['a.js', 'b.js']);
    assert.deepEqual(Object.keys(manifest).slice(-2), ['stamp', 'outputs']);
  });

  test('the compiler appends the stamp after the last statement, without moving a mapping', () => {
    const source = "import { env } from 'build-gates/compile-time';\nexport const on = env('E3');";
    const plain = transform(source, { filename: join(root, 'a.js'), resolution });
    const stamped = transform(source, { filename: join(root, 'a.js'), resolution, stamp });
    assert.equal(stamped.code, `${plain.code}\n${stampComment(stamp)}\n`);
    assert.equal(stamped.map.mappings.replace(/;+$/, ''), plain.map.mappings.replace(/;+$/, ''));
    assert.deepEqual(stampsIn(stamped.code), [stamp]);
    assert.deepEqual(stampsIn(plain.code), []);
    // Only comments carry a stamp: the same text in a string, a template, or
    // a JSON module does not.
    const text = stampComment('bg1:0000000000000000');
    assert.deepEqual(stampsIn(`export const a = ${JSON.stringify(text)};`), []);
    assert.deepEqual(stampsIn(`export const a = \`\n${text}\n\`;`), []);
    assert.deepEqual(stampsIn(`{ "example": ${JSON.stringify(text)} }`), []);
    assert.deepEqual(stampsIn(`const a = <div>{1}</div>;\n${text}\n`), ['bg1:0000000000000000']);
    assert.deepEqual(stampsIn(`const a = <T,>(x: T) => x;\n${text}\n`), ['bg1:0000000000000000']);
  });

  test('flags a module stamped for another target, by comment or by the manifest beside it', () => {
    const check = createProvenanceCheck(resolution);
    const lib = join(root, 'lib');
    mkdirSync(join(lib, 'dist'), { recursive: true });
    writeFileSync(join(lib, 'package.json'), '{}');
    const file = join(lib, 'dist', 'main.js');

    assert.equal(check(file, 'export {};'), undefined);
    assert.equal(check(file, `export {};\n${stampComment(stamp)}`), 'own');
    const byComment = check(file, `export {};\n${stampComment(targetStamp(other))}`);
    assert.equal(byComment?.code, 'BG302');
    assert.match(byComment.message, /another target or config/);

    const manifestFile = join(lib, 'dist', DEFAULT_MANIFEST_FILE);
    writeFileSync(manifestFile, serializeManifest(createManifest(other, { stamp: targetStamp(other), outputs: ['main.js'] })));
    const fresh = createProvenanceCheck(resolution);
    const byManifest = fresh(file, 'export {};');
    assert.equal(byManifest?.code, 'BG302');
    assert.match(byManifest.message, /compiled by Build Gates for "E0", as .*build-gates\.json records, but this build is for "E3"/);
    // A module the manifest lists for this build's own stamp counts as
    // compiled for it, comment or not, so a rebundle keeps the stamp.
    writeFileSync(manifestFile, serializeManifest(createManifest(resolution, { stamp, outputs: ['main.js'] })));
    assert.equal(createProvenanceCheck(resolution)(file, 'export {};'), 'own');
    // A manifest from another release can have fields this one does not know,
    // and can lack ones it does (docs/guide/stability.md).
    const { compilerVersion: _version, environments: _environments, ...fewer } = createManifest(other, { stamp: targetStamp(other), outputs: ['main.js'] });
    writeFileSync(manifestFile, JSON.stringify({ later: { nested: [1] }, ...fewer, another: 'field' }));
    assert.equal(createProvenanceCheck(resolution)(file, 'export {};')?.code, 'BG302');
    writeFileSync(manifestFile, serializeManifest(createManifest(other, { stamp: targetStamp(other), outputs: ['main.js'] })));
    // A module the manifest does not list is not its output.
    assert.equal(fresh(join(lib, 'dist', 'other.js'), 'export {};'), undefined);
    // The search passes a package.json that only marks a format's directory
    // (#130), and stops at one that names a package.
    const nested = join(lib, 'dist', 'esm');
    mkdirSync(nested);
    writeFileSync(manifestFile, serializeManifest(createManifest(other, { stamp: targetStamp(other), outputs: ['esm/main.js', 'main.js'] })));
    for (const [contents, code] of [['{ "type": "module" }', 'BG302'], ['{}', 'BG302'], ['not JSON', 'BG302'],
      ['{ "name": "nested", "type": "module" }', undefined]]) {
      writeFileSync(join(nested, 'package.json'), contents);
      assert.equal(createProvenanceCheck(resolution)(join(nested, 'main.js'), 'export {};')?.code, code, contents);
    }

    // A host restored the module from its cache, and the library has been
    // compiled again since (#133).
    writeFileSync(manifestFile, serializeManifest(createManifest(resolution, { stamp, outputs: ['main.js'] })));
    writeFileSync(file, 'export const now = 1;');
    const restored = createProvenanceCheck(resolution);
    assert.equal(restored.recordedStamp(file), stamp);
    assert.equal(restored.recordedStamp(join(lib, 'dist', 'other.js')), undefined);
    for (const [module, code] of [
      [{ readStamp: targetStamp(other), unchanged: false }, 'BG302'],
      [{ readStamp: stamp, unchanged: true }, undefined],
      // Read before the library had a manifest.
      [{ unchanged: true }, 'BG302'],
      [{ unchanged: false }, undefined],
    ]) assert.equal(restored.outdated(file, 'export const before = 1;', module)?.code, code, JSON.stringify(module));
    assert.equal(restored.outdated(file, 'export const now = 1;', { unchanged: true }), undefined);

    // The same target under another config.
    writeFileSync(manifestFile, serializeManifest(createManifest(resolution, { stamp: 'bg1:0000000000000000', outputs: ['main.js'] })));
    const sameTarget = createProvenanceCheck({ ...resolution, configDigest: 'sha256:other' })(file, 'export {};');
    assert.match(sameTarget.message, /for "E3" under another config/);
    rmSync(manifestFile);
  });
});
