import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import { retire } from '../src/index.js';

const resolution = { config: { environments: ['old', 'qa', 'prod'], groups: { g: ['old', 'qa'] } }, target: 'qa' };
const IMPORT = "import { env } from 'build-gates/compile-time';\n";
const change = (code, value, filename = 'a.tsx') => retire(IMPORT + code, { filename, resolution, names: new Set(['old']), value });
/** The code after the change, without the import; `keeps` says whether that has to be there. */
function after(code, value, { keeps = false, filename } = {}) {
  const result = change(code, value, filename);
  assert.equal(result.code.startsWith(IMPORT), keeps, result.code);
  // What keeps it a module, where nothing else does.
  return result.code.replace(IMPORT, '').replace(/^export \{\};\n/, '');
}

describe('retire (#148)', () => {
  test('keeps one side of an if, at its own indentation', () => {
    const code = "function f() {\n  if (env('old')) {\n    const a = 1;\n    // Why.\n    go(a);\n  } else {\n    other();\n  }\n}";
    assert.equal(after(code, true), 'function f() {\n  const a = 1;\n  // Why.\n  go(a);\n}');
    assert.equal(after(code, false), 'function f() {\n  other();\n}');
    assert.equal(after("a();\nif (env('old')) {\n  b();\n}\nc();", false), 'a();\nc();');
  });

  test('keeps an else if chain', () => {
    const code = "if (x) a();\nelse if (env('old')) b();\nelse c();";
    assert.equal(after(code, true), 'if (x) a();\nelse b();');
    assert.equal(after(code, false), 'if (x) a();\nelse c();');
    assert.equal(after("if (x) a();\nelse if (env('old')) b();", false), 'if (x) a();');
  });

  test('simplifies expressions', () => {
    for (const [code, yes, no] of [
      ["x = env('old') ? a : b;", 'x = a;', 'x = b;'], ["x = !env('old') && a;", 'x = false;', 'x = a;'],
      ["x = () => env('old') ? { a } : b;", 'x = () => ({ a });', 'x = () => b;'], ["x = 1 + (env('old') ? a : b);", 'x = 1 + (a);', 'x = 1 + (b);'],
      ["env('old') && a();", 'a();', ''], ["x = env('old') || (a, b);", 'x = true;', 'x = (a, b);'],
      ["x = <p>{env('old') && <b />}</p>;", 'x = <p><b /></p>;', 'x = <p></p>;'],
    ]) assert.deepEqual([after(code, true), after(code, false)], [yes, no]);
  });

  test('a call that names others too keeps them', () => {
    assert.equal(after("x = env('old', 'qa');", false, { keeps: true }), "x = env('qa');");
    assert.equal(after("x = env('old', 'qa');", true), 'x = true;');
    assert.equal(after("x = env('g') && env('old');", false, { keeps: true }), "x = env('g') && false;");
  });

  test('a name that is not declared, one that is escaped, and an import in both scripts', () => {
    assert.equal(after("x = typeof (env('old') && y);", true), 'x = typeof (0, y);');
    assert.equal(after("if (env('old')) { const foo = 1; }\nx = \\u0066oo;", true), '{ const foo = 1; }\nx = \\u0066oo;');
    const both = `<script>\n${IMPORT}export default {};\n</script>\n<script setup>\n${IMPORT}go(env('old'));\n</script>\n`;
    assert.equal(change(both, true, 'A.vue').code.replace(IMPORT, ''), '<script>\nexport default {};\n</script>\n<script setup>\ngo(true);\n</script>\n');
  });

  test('what would join into something that is not JavaScript, and entities in a template', () => {
    assert.equal(after("let a = 1\nif (env('old')) {}\n/foo/.test(a)", false), 'let a = 1\n;/foo/.test(a)');
    assert.equal(after("x = env('old')in y;", true), 'x = true in y;');
    assert.equal(after("const f = () => { return!env('old'); };\nconst g = () => { return!env('old')||a; };", true), 'const f = () => { return false; };\nconst g = () => { return a; };');
    assert.equal(after("(() => { delete (env('old') && x); })();", true, { filename: 'a.js' }), '(() => { delete (0, x); })();');
    const vue = `<script setup>\n${IMPORT}</script>\n<template><p :a="env('old') ? &quot;x&quot; : &quot;y&quot;" /></template>`;
    const several = `<script setup>\n${IMPORT}</script>\n<template><p :a="env('old', &quot;qa&quot;, &#39;prod&#39;) &amp;&amp; b" /></template>`;
    assert.ok(change(several, false, 'A.vue').code.includes('<p :a="env(&quot;qa&quot;, &quot;prod&quot;) &amp;&amp; b" />'));
    assert.ok(change(vue, true, 'A.vue').code.includes('<p :a="true ? &quot;x&quot; : &quot;y&quot;" />'));
  });

  test('removes the import when the last calls went with a branch', () => {
    assert.equal(after("if (env('old')) { env('qa') && go(); }\nb();", false), 'b();');
  });

  test('keeps the file a module, and changes no comment', () => {
    assert.equal(change("go(env('old'));", true).code, 'export {};\ngo(true);');
    assert.equal(change("import a from 'a';\ngo(env('old'));", true).code, "import a from 'a';\ngo(true);");
    assert.equal(after("if (/* env('old') || b */ env('old') || b) a(); else if (env('old')) c();", false), "if (/* env('old') || b */ b) a();");
  });

  test('lists what stays for a person to look at', () => {
    assert.deepEqual(change("const on = env('old');\nwhile (env('old')) a();", false).left, [
      { line: 2, column: 12, value: false }, { line: 3, column: 8, value: false },
    ]);
    assert.deepEqual(change("if (env('old')) a();", false).left, []);
  });

  test('keeps what other code could need', () => {
    assert.equal(after("if (env('old')) { var a = 1; }\nlog(a);", false), 'if (false) { var a = 1; }\nlog(a);');
    assert.equal(after("const a = 1;\nif (env('old')) { const a = 2; go(a); }", true), 'const a = 1;\n{ const a = 2; go(a); }');
    assert.equal(after("a()\nif (env('old')) [b].forEach(c)", true), 'a()\n{ [b].forEach(c) }');
    assert.equal(after("a = {}\nif (env('old')) [b].forEach(c)", true), 'a = {}\n{ [b].forEach(c) }');
    assert.equal(after("(env('old') ? a.b : c)(1); new (env('old') ? a.b : c)(); (env('old') && a.b)`x`; delete (env('old') && a.b);", true),
      '(0, a.b)(1); new (a.b)(); (0, a.b)`x`; delete (0, a.b);');
    assert.equal(after("if (env('old')) {\n  a = {}\n}\n(b)", true), 'a = {};\n(b)');
    assert.equal(after("a = {}\nif (env('old')) go()\n// Why.\nif (env('old')) go();\n// Next.\n(b)", false), 'a = {};\n// Why.\n// Next.\n(b)');
    assert.equal(after("if (x) {\n  if (env('old')) {\n    a = 'b\\\n      c';\n  }\n}", true), "if (x) {\n  a = 'b\\\n      c';\n}");
    let nested = 'a();';
    for (let depth = 0; depth < 40; depth += 1) nested = `if (env('old')) { const x = 1; ${nested} go(x); }`;
    assert.equal(after(nested, true).match(/\{/g).length, 39);
    assert.equal(after("if (env('old')) { a = {} } b();", true), 'a = {}; b();');
    assert.equal(after("if (env('old')) {\n  if (a) { b(); }\n}\nc();", true), 'if (a) { b(); }\nc();');
    const options = { filename: 'a.js', resolution, names: new Set(['old']), value: true };
    assert.equal(retire(`a()\n${IMPORT}if (env('old')) [b].forEach(c)`, options).code, 'a()\nexport {};\n[b].forEach(c)');
    assert.equal(retire(`import a from 'a'\n${IMPORT}if (env('old')) [b].forEach(c)`, options).code, "import a from 'a'\n;[b].forEach(c)");
    assert.equal(retire(`'use client'\n${IMPORT}// Why.\ngo(env('old'))`, options).code, "'use client'\nexport {};\n// Why.\ngo(true)");
    assert.equal(after("if (env('old')) { const foo = 1; }\nx = eval('fo' + 'o');", true), "{ const foo = 1; }\nx = eval('fo' + 'o');");
    for (const kind of ['using', 'await using']) assert.equal(after(`if (env('old')) { ${kind} r = open(); r.go(); }\nb();`, true), `{ ${kind} r = open(); r.go(); }\nb();`);
  });

  test('in a component, simplifies the script and only replaces calls in the template', () => {
    const vue = `<script setup>\n${IMPORT}const a = env('old') ? 1 : 2;\n</script>\n<template>\n  <p v-if="env('old')">{{ env('old') ? 'x' : 'y' }}</p>\n</template>\n`;
    const { code, left } = retire(vue, { filename: 'A.vue', resolution, names: new Set(['old']), value: true });
    assert.equal(code, "<script setup>\nconst a = 1;\n</script>\n<template>\n  <p v-if=\"true\">{{ 'x' }}</p>\n</template>\n");
    assert.deepEqual(left, [{ line: 6, column: 12, value: true }]);
  });

  test('a module that does not name it is not changed', () => {
    assert.equal(change("env('qa') && a();", false), null);
    assert.equal(retire('a();', { filename: 'a.js', resolution, names: new Set(['old']), value: true }), null);
  });
});
