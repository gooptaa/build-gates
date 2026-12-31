// The check that keeps another target's compiled code out of a build (ADR
// 0016), one rule at a time. Mutation tests (issue #167) showed that the other
// suites ran this code without noticing when most of these rules were broken.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, describe, test } from 'node:test';

import { BuildGatesError, createProvenanceCheck, manifestRecords, stampComment, stampsIn, targetStamp } from '../src/index.js';

const qa = { target: 'qa', configDigest: 'sha256:one' };
const prod = { target: 'prod', configDigest: 'sha256:one' };
const own = targetStamp(qa);
const other = targetStamp(prod);
const comment = stampComment(other);

describe('stampsIn', () => {
  const cases = [
    ['a comment', `run();\n${comment}\n`, [other]],
    ['a comment beside code', `run(); ${comment} run();`, [other]],
    ['two', `${stampComment(own)}\n${comment}`, [own, other]],
    ['JSX', `const a = <b>{'x'}</b>; ${comment}`, [other]],
    ['TypeScript that is not JSX', `const a = <T>b; ${comment}`, [other]],
    ['TypeScript with JSX', `const a: T = <b/>; ${comment}`, [other]],
    ['a return and an await outside a function', `if (x) return; ${comment}\nawait y;`, [other]],
    ['an error that a parser recovers from', `let a; let a; ${comment}`, [other]],
    ['a string', `const a = ${JSON.stringify(comment)};`, []],
    ['a line of a template', `const a = \`\n${comment}\n\`;`, []],
    ['a line of a template, with an error that a parser recovers from', `let a; let a; const b = \`\n${comment}\n\`;`, []],
    ['a line of a template, with a return outside a function', `const a = \`\n${comment}\n\`; return a;`, []],
    ['a line of a template, with JSX', `const a = <b>{\`\n${comment}\n\`}</b>;`, []],
    ['a line of a template, with TypeScript', `const a = <T>\`\n${comment}\n\`;`, []],
    ['a line of a template, with TypeScript and JSX', `const a: T = <b>{\`\n${comment}\n\`}</b>;`, []],
    ['a line comment', `//${comment.slice(2, -2)}\n// ${comment}`, []],
    ['more text in the comment', `${comment.replace(' */', ' and more */')}\n/*! see build-gates ${other} */ /*! build-gates bg1: */`, []],
    ['a digest that is too short', '/*! build-gates bg1:0123 */', []],
    // Code that no parser takes: only a comment on a line of its own, as the compiler writes it.
    ['its own line, in code that does not parse', `@@ (\n${comment}\n`, [other]],
    ['its own line with spaces, in code that does not parse', `@@ (\n \t ${comment} \t \n`, [other]],
    ['beside code that does not parse', `@@ ( ${comment}\n${comment} @@`, []],
    ['a digest that is too short, in code that does not parse', '@@ (\n/*! build-gates bg1:0123 */\n', []],
  ];
  for (const [name, code, expected] of cases) test(name, () => assert.deepEqual(stampsIn(code), expected));

  test('what is not text has none', () => {
    for (const value of [undefined, null, 1, [comment], Buffer.from(comment)]) assert.deepEqual(stampsIn(value), []);
  });
});

const record = ({ target, configDigest }, outputs) => ({ target, configDigest, stamp: targetStamp({ target, configDigest }), outputs });
const manifest = (first, others) => ({ tool: 'build-gates', schemaVersion: 1, ...first, ...(others && { others }) });

describe('manifestRecords', () => {
  const a = record(qa, ['a.js']);
  const b = record(prod, ['b.js']);

  test('its own record, then the others', () => {
    assert.deepEqual(manifestRecords(manifest({ ...a, compilerVersion: '1' }, [b])), [a, b]);
    assert.deepEqual(manifestRecords(manifest(a)), [a]);
    // A build that compiled nothing has only the others.
    assert.deepEqual(manifestRecords(manifest({ target: 'qa' }, [b])), [b]);
  });

  test('nothing from what is not a manifest', () => {
    for (const value of [null, undefined, [], 'text', {}, { ...manifest(a), tool: 'other' }, { ...manifest(a), schemaVersion: 2 }, { ...a, schemaVersion: 1 }, { ...a, tool: 'build-gates' }]) {
      assert.deepEqual(manifestRecords(value), [], JSON.stringify(value));
    }
  });

  test('a malformed record is left out, and the rest stay', () => {
    const malformed = [null, 'text', ...['target', 'configDigest', 'stamp', 'outputs'].map(key => ({ ...b, [key]: undefined })), { ...b, outputs: 'b.js' }, { ...b, stamp: 1 }];
    assert.deepEqual(manifestRecords(manifest(a, [...malformed, b])), [a, b]);
    assert.deepEqual(manifestRecords(manifest(a, { 0: b, length: 1 })), [a]);
  });
});

const base = realpathSync(mkdtempSync(join(tmpdir(), 'build-gates-provenance-')));
after(() => rmSync(base, { recursive: true, force: true }));
let count = 0;
/** A directory with these files; a value that is not text is written as JSON. */
function tree(files) {
  const dir = join(base, String(++count));
  for (const [name, content] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, name)), { recursive: true });
    writeFileSync(join(dir, name), typeof content === 'string' ? content : JSON.stringify(content));
  }
  return name => join(dir, name);
}

const rejects = (result, pattern, file) => {
  assert.ok(result instanceof BuildGatesError, String(result));
  assert.equal(result.code, 'BG302');
  assert.match(result.message, pattern);
  assert.equal(result.file, file);
};

describe('a check', () => {
  const plain = 'export const a = 1;\n';
  const pkg = { name: 'lib' };

  test('by the manifest: this target, another, another config, and none', () => {
    const at = tree({ 'package.json': pkg, 'dist/build-gates.json':
      manifest(record(qa, ['own.js']), [record(prod, ['prod.js']), record({ target: 'qa', configDigest: 'sha256:two' }, ['config.js'])]) });
    const check = createProvenanceCheck(qa);
    assert.equal(check(at('dist/own.js'), plain), 'own');
    rejects(check(at('dist/prod.js'), plain), /compiled by Build Gates for "prod", as .*build-gates\.json records, but this build is for "qa"/, at('dist/prod.js'));
    rejects(check(at('dist/config.js'), plain), /for "qa" under another config \(sha256:two, not sha256:one\)/, at('dist/config.js'));
    assert.equal(check(at('dist/unlisted.js'), plain), undefined);
    assert.deepEqual(['own', 'prod', 'unlisted'].map(name => check.recordedStamp(at(`dist/${name}.js`))), [own, other, undefined]);
  });

  test('a file recorded for two targets fails, in either order', () => {
    for (const [first, second] of [[qa, prod], [prod, qa]]) {
      const at = tree({ 'package.json': pkg, 'build-gates.json': manifest(record(first, ['a.js']), [record(second, ['a.js'])]) });
      rejects(createProvenanceCheck(qa)(at('a.js'), plain), /for "prod"/, at('a.js'));
    }
  });

  test('by a comment, with or without a record', () => {
    const at = tree({ 'package.json': pkg, 'build-gates.json': manifest(record(qa, ['own.js'])) });
    const check = createProvenanceCheck(qa);
    assert.equal(check(at('a.js'), `${plain}${stampComment(own)}`), 'own');
    rejects(check(at('a.js'), `${plain}${comment}`), /its stamp is bg1:/, at('a.js'));
    // One of another target anywhere, as in a file that bundled two.
    rejects(check(at('own.js'), `${stampComment(own)}\n${plain}${comment}`), /its stamp is bg1:/, at('own.js'));
  });

  test('a module that this build compiled', () => {
    const at = tree({ 'package.json': pkg });
    const check = createProvenanceCheck(qa);
    const mark = stampComment(own);
    assert.equal(check(at('a.js'), `${plain}${mark}`, { compiled: true }), 'own');
    // A later loader may have removed the comment.
    assert.equal(check(at('a.js'), plain, { compiled: true }), 'own');
    // A stamp in a string is not one, and a comment that the source had is.
    assert.equal(check(at('a.js'), `const text = ${JSON.stringify(comment)};\n${mark}`, { compiled: true }), 'own');
    rejects(check(at('a.js'), `${comment}\n${plain}${mark}`, { compiled: true }), /its stamp is bg1:/, at('a.js'));
  });

  test('the search for a manifest ends at the package', () => {
    const files = { 'build-gates.json': manifest(record(prod, ['lib/dist/a.js'])), 'lib/dist/a.js': plain };
    const result = marker => {
      const at = tree({ ...files, 'lib/package.json': marker });
      return createProvenanceCheck(qa)(at('lib/dist/a.js'), plain);
    };
    assert.equal(result(pkg), undefined);
    // Neither a marker without a name nor a file that is not JSON is a package.
    for (const marker of [{ type: 'module' }, { name: 1 }, 'cut off']) assert.equal(result(marker)?.code, 'BG302', JSON.stringify(marker));
  });

  test('a manifest that is not one records nothing, and the next one up still counts', () => {
    for (const content of ['', '{"tool":"build-ga', 'null', { tool: 'other' }]) {
      const at = tree({ 'package.json': pkg, 'dist/build-gates.json': content, 'build-gates.json': manifest(record(prod, ['dist/a.js'])) });
      assert.equal(createProvenanceCheck(qa)(at('dist/a.js'), plain)?.code, 'BG302', JSON.stringify(content));
    }
  });

  test('a manifest is read once for each check, so that one build has one answer', () => {
    const at = tree({ 'package.json': pkg, 'build-gates.json': manifest(record(prod, ['a.js'])) });
    const check = createProvenanceCheck(qa);
    assert.equal(check.recordedStamp(at('a.js')), other);
    writeFileSync(at('build-gates.json'), JSON.stringify(manifest(record(qa, ['a.js']))));
    assert.equal(check.recordedStamp(at('a.js')), other);
    assert.equal(createProvenanceCheck(qa).recordedStamp(at('a.js')), own);
  });
});

describe('a module that a cache restored', () => {
  const old = 'export const a = "old";\n';
  const now = 'export const a = "new";\n';
  // The library on disk: recorded for this target, for another, or not at all.
  const at = tree({
    'own/package.json': { name: 'a' }, 'own/build-gates.json': manifest(record(qa, ['a.js', 'gone.js'])), 'own/a.js': now,
    'prod/package.json': { name: 'b' }, 'prod/build-gates.json': manifest(record(prod, ['a.js'])), 'prod/a.js': now,
    'none/package.json': { name: 'c' }, 'none/a.js': now,
  });
  const outdated = (library, code, module) => createProvenanceCheck(qa).outdated(at(`${library}/a.js`), code, { unchanged: true, ...module });
  const again = /from before the library was compiled again for "qa", so its code can be for another target/;
  const lost = /from before the library lost the build-gates\.json that recorded it for another target or config/;

  test('read when it was recorded for another target', () => {
    rejects(outdated('own', old, { readStamp: other }), again, at('own/a.js'));
    rejects(outdated('none', old, { readStamp: other }), lost, at('none/a.js'));
    // Whatever a loader did to it.
    rejects(outdated('own', old, { readStamp: other, unchanged: false }), again, at('own/a.js'));
  });

  test('read when it was recorded for this one', () => {
    for (const library of ['own', 'none']) assert.equal(outdated(library, old, { readStamp: own }), undefined, library);
  });

  test('read without a record: the code decides, unless a loader changed it', () => {
    rejects(outdated('own', old), again, at('own/a.js'));
    assert.equal(outdated('own', now), undefined);
    assert.equal(outdated('own', old, { unchanged: false }), undefined);
    // Never recorded: an ordinary module, whose cache is its host's business.
    assert.equal(outdated('none', old), undefined);
  });

  test('a byte order mark is not a change, and a missing file is one', () => {
    assert.equal(outdated('own', `\uFEFF${now}`), undefined);
    rejects(outdated('own', now.replace('new', '\uFEFFnew')), again, at('own/a.js'));
    const check = createProvenanceCheck(qa);
    rejects(check.outdated(at('own/gone.js'), old, { unchanged: true }), again, at('own/gone.js'));
  });

  test('recorded for another target now: left to the check itself', () => {
    for (const readStamp of [undefined, own, other]) assert.equal(outdated('prod', old, { readStamp }), undefined);
    assert.equal(createProvenanceCheck(qa)(at('prod/a.js'), old).code, 'BG302');
  });
});
