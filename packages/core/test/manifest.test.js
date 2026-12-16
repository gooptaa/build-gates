import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, sep } from 'node:path';
import { after, describe, test } from 'node:test';

import {
  DEFAULT_MANIFEST_FILE, coreVersion, createManifest, parseManifestOption, resolveBuildGates,
  serializeManifest,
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
    for (const off of [undefined, false]) assert.equal(parseManifestOption(off), undefined);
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
