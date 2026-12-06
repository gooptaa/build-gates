import assert from 'node:assert/strict';
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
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
