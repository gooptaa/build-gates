import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import { TraceMap, originalPositionFor } from '@jridgewell/trace-mapping';
import { parse } from '@babel/parser';

import { BuildGatesError, mentionsSpecifier, referencesCompileTime, transform, validateConfig } from '../src/index.js';

const config = validateConfig({ environments: ['E0', 'E1', 'E2', 'E3', 'prod-eu', 'PROD'] });
const IMPORT = "import { env } from 'build-gates/compile-time';\n";

function compile(source, { target = 'E3', filename = 'module.ts', ...rest } = {}) {
  return transform(source, { filename, resolution: { config, target }, ...rest });
}

/** Drop removed-import statements and collapse whitespace. */
const squash = code => code.replace(/^(?:;|export \{\};)$/gm, '').replace(/\s+/g, ' ').trim();

function diagnostics(source, options) {
  try {
    compile(source, options);
  } catch (error) {
    assert.ok(error instanceof BuildGatesError, error.stack);
    return error;
  }
  assert.fail('expected a BuildGatesError');
}

describe('transform: predicate replacement', () => {
  test('returns null for a module that never mentions the specifier', () => {
    assert.equal(compile("const env = (x) => x; env('E3');"), null);
  });

  test('implements env(a, b, ...) as membership of the target', () => {
    const source = `${IMPORT}export const v = [env('E2', 'E3'), env('E0', 'E1'), env(\`E1\`, 'E3',), env('E3')];`;
    assert.equal(squash(compile(source, { target: 'E3' }).code),
      'export const v = [true, false, true, true];');
    assert.equal(squash(compile(source, { target: 'E1' }).code),
      'export const v = [false, true, true, false];');
  });

  test('implements env(name) === target, with no ordering between names', () => {
    const source = `${IMPORT}export const v = [env('E0'), env('E1'), env('E2'), env('E3')];`;
    assert.equal(squash(compile(source, { target: 'E2' }).code),
      'export const v = [false, false, true, false];');
    assert.equal(squash(compile(source, { target: 'E3' }).code),
      'export const v = [false, false, false, true];');
  });

  test('matches names exactly and case-sensitively', () => {
    const source = `${IMPORT}export const v = [env('PROD'), env('prod-eu'), env(\`E3\`), env('E\\u0033')];`;
    assert.equal(squash(compile(source, { target: 'PROD' }).code),
      'export const v = [true, false, false, false];');
    assert.equal(squash(compile(source, { target: 'E3' }).code),
      'export const v = [false, false, true, true];');
  });

  test('supports aliases and leaves unrelated identifiers named env alone', () => {
    const source = [
      "import { env as gate } from 'build-gates/compile-time';",
      "const env = () => 'runtime';",
      "const obj = { env: 1, gate: 2 };",
      "export const v = [gate('E3'), env(), obj.env, obj.gate, 'env(\\'E3\\')'];",
    ].join('\n');
    assert.equal(squash(compile(source).code), squash([
      "const env = () => 'runtime';",
      "const obj = { env: 1, gate: 2 };",
      "export const v = [true, env(), obj.env, obj.gate, 'env(\\'E3\\')'];",
    ].join('\n')));
  });

  test('respects lexical shadowing of the imported binding', () => {
    const source = [
      IMPORT,
      "function inner(env) { return env('anything'); }",
      "{ const env = (x) => x; env(42); }",
      "export const v = env('E3') && inner((x) => x);",
    ].join('\n');
    const code = squash(compile(source).code);
    assert.match(code, /function inner\(env\) \{ return env\('anything'\); \}/);
    assert.match(code, /\{ const env = \(x\) => x; env\(42\); \}/);
    assert.match(code, /export const v = true && inner/);
  });

  test('handles nested conditions, JSX, and TypeScript syntax', () => {
    const source = [
      IMPORT,
      'type Props = { on: boolean };',
      'const Flag = ({ on }: Props) => <b data-on={on}>{env("E2") ? "two" : "other"}</b>;',
      'export const v = env("E1") || (env("E3") && !env("E0")) ? <Flag on={env("E3")} /> : null;',
      'export const w = env<string>("E3") as boolean;',
      'export const x: typeof env = null!;',
    ].join('\n');
    const code = squash(compile(source, { filename: 'view.tsx' }).code);
    assert.match(code, /\{false \? "two" : "other"\}/);
    assert.match(code, /export const v = false \|\| \(true && !false\) \? <Flag on=\{true\} \/> : null;/);
    assert.match(code, /export const w = true as boolean;/);
    assert.doesNotMatch(code, /build-gates\/compile-time/);
  });

  test('replaces calls in every value context', () => {
    const statements = [
      'class A { [env("E3")] = 1 }',
      'enum X { A = env("E3") ? 1 : 2 }',
      'namespace N { export const v = env("E3") }',
      'const { a = env("E3") } = {}',
      'function f(a = env("E3")) {}',
      '@d(env("E3")) class B { @d(env("E3")) m() {} }',
      'for (const x of [env("E3")]) {}',
      'declare module "m" { const v: typeof env }',
      'export default env("E3")',
    ];
    const { code } = compile(`${IMPORT}${statements.join('\n')}`);
    assert.doesNotMatch(code, /\benv\(/);
    assert.equal(code.match(/\btrue\b/g).length, 9);
    assert.match(code, /typeof env/);
  });

  test('keeps tokens separate when a call touches a keyword or identifier', () => {
    const source = [
      IMPORT,
      "export const a = env('E3')in { true: 1 };",
      "export const b = env('E2')instanceof Object;",
      "export const c = env('E3')as boolean;",
      "export const d = env('E3')satisfies boolean;",
      "export const e = [env('E3')/**/, env('E2')];",
    ].join('\n');
    const { code } = compile(source);
    parse(code, { sourceType: 'module', plugins: ['typescript'] });
    assert.match(code, /a = true in \{/);
    assert.match(code, /b = false instanceof Object/);
    assert.match(code, /c = true as boolean/);
    assert.match(code, /d = true satisfies boolean/);
    assert.match(code, /e = \[true\/\*\*\/, false\]/);
  });

  test('keeps statement boundaries where an import is removed', () => {
    const source = [
      'foo()',
      IMPORT.trim(),
      "[env('E3')].forEach(handle)",
      'bar()',
      "import { env as gate } from 'build-gates/compile-time'",
      "(gate('E2') ? a : b)()",
    ].join('\n');
    const { code } = compile(source, { filename: 'a.js' });
    const { program } = parse(code, { sourceType: 'module' });
    const calls = program.body.filter(node => node.type === 'ExpressionStatement');
    assert.deepEqual(calls.map(node => code.slice(node.start, node.end).replace(/\s*;$/, '')),
      ['foo()', '[true].forEach(handle)', 'bar()', '(false ? a : b)()']);
  });

  test('keeps a module a module when its only import is removed', () => {
    const marker = code => code.match(/^(?:;|export \{\};)$/gm);
    // The compile-time imports were the only module syntax.
    const second = "import { env as gate } from 'build-gates/compile-time';\n";
    assert.deepEqual(marker(compile(`${IMPORT}${second}console.log(env('E3'), gate('E2'));`,
      { filename: 'a.js' }).code), ['export {};', ';']);
    // Type-only imports and exports are erased later, so they do not count.
    assert.deepEqual(marker(compile(
      `${IMPORT}import type { T } from './t';\nexport type { T };\nconst v: T = env('E3');`).code),
      ['export {};']);
    // Other module syntax keeps the module a module.
    for (const other of ["import './side-effect.js';", 'export const x = 1;', 'export default 1;',
      "export * from './x.js';"]) {
      assert.deepEqual(marker(compile(`${IMPORT}${other}\nconsole.log(env('E3'));`, { filename: 'a.js' }).code),
        [';'], other);
    }
    const { code } = compile(`${IMPORT}console.log(env('E3'));`, { filename: 'a.js' });
    assert.equal(parse(code, { sourceType: 'unambiguous' }).program.sourceType, 'module');
  });

  test('removes type-only imports and multiple import declarations', () => {
    const source = [
      "import type { env as EnvType } from 'build-gates/compile-time';",
      "import { type env as unused, env } from 'build-gates/compile-time';",
      "import { env as again } from 'build-gates/compile-time';",
      'export const v: typeof EnvType | boolean = env("E3") && again("E2");',
    ].join('\n');
    assert.equal(squash(compile(source).code), 'export const v: typeof EnvType | boolean = true && false;');
  });

  test('removes type-only re-exports, which the host may not erase (#71)', () => {
    const forms = [
      "export type { env } from 'build-gates/compile-time';",
      "export type { env as Env } from 'build-gates/compile-time';",
      "export { type env } from 'build-gates/compile-time';",
      "export type * from 'build-gates/compile-time';",
      "export type * as api from 'build-gates/compile-time';",
    ];
    for (const form of forms) {
      assert.equal(compile(`${form}\nexport const ok = 1;`).code, ';\nexport const ok = 1;', form);
      // With an import and a call, and as the module's only syntax.
      assert.equal(squash(compile(`${IMPORT}${form}\nexport const v = env('E3');`).code), 'export const v = true;', form);
      assert.equal(compile(form).code, 'export {};', form);
    }
    // A value re-export beside a type one is still a re-export.
    assert.throws(() => compile("export { type env, env as value } from 'build-gates/compile-time';"), { code: 'BG103' });
  });

  test('parses JavaScript with JSX, CommonJS-flavored extensions, and decorators in TypeScript', () => {
    assert.equal(squash(compile(`${IMPORT}export default () => <i>{env('E3')}</i>;`,
      { filename: 'a.jsx' }).code), 'export default () => <i>{true}</i>;');
    assert.equal(squash(compile(`${IMPORT}export const v = env('E3');`, { filename: 'a.mjs' }).code),
      'export const v = true;');
    assert.equal(squash(compile(`${IMPORT}@sealed class A { m = env('E3'); }`, { filename: 'a.ts' }).code),
      '@sealed class A { m = true; }');
  });

  test('leaves a module that only mentions the specifier in comments or strings to the host (#72)', () => {
    for (const source of [
      "// see build-gates/compile-time\nexport const s = 'build-gates/compile-time';",
      "console.log('build-gates/compile-time', `build-gates/compile-time`);",
    ]) {
      assert.equal(compile(source), null, source);
    }
  });

  test('compiles a specifier written with escapes (#65)', () => {
    const B = '\\';
    for (const spelling of [
      `build${B}u002dgates/compile-time`, `build${B}x2Dgates/compile${B}u{00002d}time`,
      `build-gates${B}/compile-time`, `build${B}-gates/compile-time`, `bui${B}\nld-gates/compile-time`,
    ]) {
      const source = `import { env } from '${spelling}';\nlog(env('E3'), env('E2'));`;
      assert.equal(mentionsSpecifier(source), true, spelling);
      assert.equal(referencesCompileTime(source, 'module.ts'), true, spelling);
      assert.equal(squash(compile(source).code), 'log(true, false);', spelling);
    }
    for (const other of ['BUILD-GATES/COMPILE-TIME', `build${B}x2gates/compile-time`, `build-gates/compile-ti${B}u0045e`]) {
      assert.equal(mentionsSpecifier(`import x from '${other}';`), false, other);
    }
  });

  test('compiles any number of aliases in one traversal (#72)', () => {
    // A traversal per alias took about 11 seconds for 1,600; one takes well under one.
    const n = 1600;
    const names = Array.from({ length: n }, (_, i) => `env as g${i}`).join(', ');
    const calls = Array.from({ length: n }, (_, i) => `g${i}('${i % 2 ? 'E3' : 'E2'}')`).join(', ');
    const started = performance.now();
    const { code } = compile(`import { ${names} } from 'build-gates/compile-time';\nlog(${calls});`);
    assert.ok(performance.now() - started < 3000, `${n} aliases took ${Math.round(performance.now() - started)} ms`);
    assert.equal(squash(code), `log(${Array.from({ length: n }, (_, i) => String(i % 2 === 1)).join(', ')});`);
  });

  test('names too deep a nesting instead of a syntax error (#72)', () => {
    let expression = '0';
    for (let i = 0; i < 20000; i++) expression = `(env('E3') ? ${expression} : 0)`;
    assert.throws(() => compile(`${IMPORT}export const v = ${expression};`), error => error.code === 'BG104'
      && /nests expressions too deeply[^]*call stack ran out[^]*Split the deepest expression/.test(error.message));
  });

  test('rejects a target outside the configured environments', () => {
    assert.throws(() => compile(`${IMPORT}env('E3');`, { target: 'E9' }), { code: 'BG002' });
  });
});

describe('transform: groups', () => {
  const grouped = validateConfig({
    environments: ['DEV', 'QA', 'E3-A', 'E3-B'],
    groups: { E3: ['E3-A', 'E3-B'], TEST: ['DEV', 'QA'] },
  });
  const build = (source, target, filename = 'module.ts') =>
    squash(transform(source, { filename, resolution: { config: grouped, target } }).code);
  const fail = (source, target = 'DEV') => {
    try {
      transform(source, { filename: 'g.ts', resolution: { config: grouped, target } });
    } catch (error) {
      assert.ok(error instanceof BuildGatesError, error.stack);
      return error;
    }
    return assert.fail('expected a BuildGatesError');
  };

  test('a group is true in a build of any of its environments', () => {
    const source = `${IMPORT}export const v = [env('E3'), env('E3', 'DEV'), env('E3', 'E3-A'), env('TEST', 'E3'), env(\`TEST\`)];`;
    assert.equal(build(source, 'E3-A'), 'export const v = [true, true, true, true, false];');
    assert.equal(build(source, 'E3-B'), 'export const v = [true, true, true, true, false];');
    assert.equal(build(source, 'DEV'), 'export const v = [false, true, false, true, true];');
    assert.equal(build(source, 'QA'), 'export const v = [false, false, false, true, true];');
  });

  test('works through aliases, nesting, and TSX', () => {
    const source = "import { env as is } from 'build-gates/compile-time';\n" +
      "export const App = () => is('E3') ? <b>{is('E3-A') && 'a'}</b> : null;";
    assert.equal(build(source, 'E3-B', 'app.tsx'), "export const App = () => true ? <b>{false && 'a'}</b> : null;");
  });

  test('rejects naming a group twice with BG101', () => {
    assert.equal(fail(`${IMPORT}env('E3', 'DEV', 'E3');`).code, 'BG101');
  });

  test('lists environments and groups for an unknown name', () => {
    const error = fail(`${IMPORT}env('E4', 'e3');`);
    assert.deepEqual(error.diagnostics.map(({ code }) => code), ['BG102', 'BG102']);
    assert.match(error.message,
      /"E4" is not a configured environment or group\. Configured: "DEV", "QA", "E3-A", "E3-B"\. Groups: "E3", "TEST"\./);
  });

  test('escapes a name with a look-alike character (#80)', () => {
    // The second letter is U+0430 CYRILLIC SMALL LETTER A, not "a".
    assert.match(diagnostics(`${IMPORT}env('E\u0430');`).message,
      /"E\u0430" \("E\\u0430"\) is not a configured environment\. Configured: "E0", /);
  });

  test('keeps the message for a config without groups', () => {
    assert.match(diagnostics(`${IMPORT}env('E99');`).message,
      /"E99" is not a configured environment\. Configured: "E0", "E1", "E2", "E3", "prod-eu", "PROD"\. \(/);
  });

  test('rejects a group as the target', () => {
    assert.equal(fail(`${IMPORT}env('E3');`, 'E3').code, 'BG002');
  });
});

describe('transform: diagnostics', () => {
  const cases = [
    ['BG101', 'no argument', 'env()'],
    ['BG101', 'a variable among names', "env('E3', target)"],
    ['BG101', 'a repeated name', "env('E2', 'E3', 'E2')"],
    ['BG101', 'a repeated name, spelled differently', "env('E3', `E3`)"],
    ['BG101', 'a variable argument', 'env(target)'],
    ['BG101', 'a template with substitutions', 'env(`E${n}`)'],
    ['BG101', 'a spread argument', "env(...['E3'])"],
    ['BG101', 'a non-string literal', 'env(3)'],
    ['BG102', 'an unknown name', "env('E99')"],
    ['BG102', 'a miscased name', "env('e3')"],
    ['BG102', 'an empty name', "env('')"],
    ['BG102', 'an unknown name among known ones', "env('E2', 'E99')"],
    ['BG103', 'optional call', "env?.('E3')"],
    ['BG103', 'new', "new env('E3')"],
    ['BG103', 'env.call', "env.call(null, 'E3')"],
    ['BG103', 'a value reference', 'const f = env'],
    ['BG103', 'a sequence callee', "(0, env)('E3')"],
    ['BG103', 'a tagged template', 'env`E3`'],
    ['BG103', 'a non-null callee', "env!('E3')"],
    ['BG103', 'a reassignment', 'env = () => true'],
    ['BG103', 'a local re-export', 'export { env }'],
    ['BG103', 'a shorthand property', 'const o = { env }'],
    ['BG103', 'export assignment', 'export = env'],
    ['BG103', 'a member access', 'const n = env.name'],
    ['BG103', 'a JSX element', '<Env />', "import { env as Env } from 'build-gates/compile-time';\n"],
  ];
  for (const [code, label, statement, header = IMPORT] of cases) {
    test(`${code}: ${label}`, () => {
      const error = diagnostics(`${header}${statement};`, { filename: 'case.tsx' });
      assert.equal(error.code, code, error.message);
      assert.equal(error.file, 'case.tsx');
      assert.equal(error.line, 2);
      assert.match(error.message, new RegExp(`^\\[${code}\\] Build Gates: .*\\(case\\.tsx:2:\\d+\\)`));
    });
  }

  const moduleCases = [
    ['a namespace import', "import * as bg from 'build-gates/compile-time';"],
    ['a default import', "import bg from 'build-gates/compile-time';"],
    ['an unknown named import', "import { other } from 'build-gates/compile-time';"],
    ['a side-effect import', "import 'build-gates/compile-time';"],
    ['a re-export', "export { env } from 'build-gates/compile-time';"],
    ['an export star', "export * from 'build-gates/compile-time';"],
    ['a dynamic import', "const m = import('build-gates/compile-time');"],
    ['a require', "const m = require('build-gates/compile-time');"],
    ['an import-equals', "import m = require('build-gates/compile-time');"],
  ];
  for (const [label, source] of moduleCases) {
    test(`BG103: ${label}`, () => {
      assert.equal(diagnostics(source).code, 'BG103');
    });
  }

  test('allows a locally bound require', () => {
    const source = "const require = (x) => x;\nexport const m = require('build-gates/compile-time');";
    assert.equal(compile(source).code, source);
  });

  test('reports each unknown name in a multi-name call', () => {
    const error = diagnostics(`${IMPORT}env('E98', 'E3', 'E99');`);
    assert.deepEqual(error.diagnostics.map(({ code, column }) => [code, column]),
      [['BG102', 5], ['BG102', 18]]);
  });

  test('reports every problem in source order, with 1-based columns', () => {
    const error = diagnostics(`${IMPORT}const a = env('E99');\nconst b = env(x);\nconst c = env;`);
    assert.deepEqual(error.diagnostics.map(({ code, line, column }) => [code, line, column]),
      [['BG102', 2, 15], ['BG101', 3, 11], ['BG103', 4, 11]]);
    assert.match(error.message, /\n {2}\[BG101\] .*\(module\.ts:3:11\)\n {2}\[BG103\] /);
  });

  test('parses the syntax the hosts build (#70)', () => {
    const cases = [
      // TypeScript 5 standard decorators with an auto-accessor, and legacy parameter decorators.
      ['a.ts', `${IMPORT}class A { @dec accessor x = env('E3'); }`, "class A { @dec accessor x = true; }"],
      ['a.ts', `${IMPORT}class A { constructor(@Inject() x: string) { log(env('E3')); } }`,
        "class A { constructor(@Inject() x: string) { log(true); } }"],
      ['a.tsx', `${IMPORT}class A { @dec accessor x = <i>{env('E2')}</i>; }`, 'class A { @dec accessor x = <i>{false}</i>; }'],
      // TC39 decorators in JavaScript.
      ['a.js', `${IMPORT}@dec class Panel { on = env('E3'); }`, '@dec class Panel { on = true; }'],
      ['a.mjs', `${IMPORT}class P { @dec accessor on = env('E3'); }`, 'class P { @dec accessor on = true; }'],
      // Import attributes, in the older assert form as well.
      ['a.js', `${IMPORT}import data from './a.json' assert { type: 'json' };\nlog(env('E3'), data);`,
        "import data from './a.json' assert { type: 'json' }; log(true, data);"],
      ['a.ts', `${IMPORT}import data from './a.json' with { type: 'json' };\nlog(env('E3'), data);`,
        "import data from './a.json' with { type: 'json' }; log(true, data);"],
    ];
    for (const [filename, source, expected] of cases) {
      assert.equal(squash(compile(source, { filename }).code), expected, `${filename}: ${source}`);
    }
  });

  test('rewrites assert only in import attributes, not in strings (#70)', () => {
    const name = "from 'x' assert {";
    const withNames = validateConfig({ environments: [name, "from 'x' with   {"] });
    const source = `${IMPORT}import d from './a.json' assert { type: 'json' };\nlog(env("${name}"), d);`;
    const { code } = transform(source, { filename: 'a.js', resolution: { config: withNames, target: name } });
    assert.equal(squash(code), "import d from './a.json' assert { type: 'json' }; log(true, d);");
  });

  test('leaves a module it cannot parse alone if it only mentions the specifier (#70)', () => {
    const source = '// Feature flags come from build-gates/compile-time in other modules.\nconst = ;';
    assert.equal(compile(source, { filename: 'a.js' }), null);
    // Quoted, it may be an import, so the parse failure is reported.
    assert.equal(diagnostics("// see 'build-gates/compile-time'\nconst = ;", { filename: 'a.js' }).code, 'BG104');
  });

  test('reports parse failures and unsupported extensions with BG104', () => {
    const parseError = diagnostics(`${IMPORT}const = ;`);
    assert.equal(parseError.code, 'BG104');
    assert.equal(parseError.line, 2);
    assert.equal(diagnostics(`${IMPORT}env('E3');`, { filename: 'a.astro' }).code, 'BG104');
    assert.equal(diagnostics(`${IMPORT}const x = <div />;`, { filename: 'a.ts' }).code, 'BG104');
  });
});

describe('transform: output', () => {
  test('emits code that parses and has no compile-time import', () => {
    const { code } = compile(`${IMPORT}if (env('E3')) { console.log('on'); }`, { filename: 'a.ts' });
    const ast = parse(code, { sourceType: 'module', plugins: ['typescript'] });
    assert.ok(ast.program.body.every(node => node.type !== 'ImportDeclaration'));
  });

  test('maps code after each edit back to its original position', () => {
    const source = [
      IMPORT.trim(),
      "const first = env('E2');",
      "export function marker() { return first ? 'two' : env('E3') ? 'three' : 'none'; }",
    ].join('\n');
    const { code, map } = compile(source, { filename: 'src/flags.ts' });
    assert.deepEqual(map.sources, ['src/flags.ts']);
    assert.deepEqual(map.sourcesContent, [source]);

    const trace = new TraceMap(map);
    const locate = (needle, text) => {
      const index = text.indexOf(needle);
      const before = text.slice(0, index).split('\n');
      return { line: before.length, column: before.at(-1).length };
    };
    for (const needle of ['first =', "'two'", "'three'", "'none'"]) {
      const generated = locate(needle, code);
      const original = originalPositionFor(trace, generated);
      assert.deepEqual({ line: original.line, column: original.column }, locate(needle, source), needle);
    }
  });

  test('omits the map on request', () => {
    assert.equal(compile(`${IMPORT}env('E3');`, { sourceMap: false }).map, null);
  });
});

describe('referencesCompileTime', () => {
  const refers = source => referencesCompileTime(source, 'module.ts');

  test('finds every kind of module reference', () => {
    assert.equal(refers(`${IMPORT}env('E3');`), true);
    assert.equal(refers("import type { env } from 'build-gates/compile-time';"), true);
    assert.equal(refers("export { env } from 'build-gates/compile-time';"), true);
    assert.equal(refers("export type { env } from 'build-gates/compile-time';"), true);
    assert.equal(refers("await import('build-gates/compile-time');"), true);
    assert.equal(refers("require('build-gates/compile-time');"), true);
  });

  test('ignores mentions in comments and strings', () => {
    assert.equal(refers('// does not import build-gates/compile-time\nexport const a = 1;'), false);
    assert.equal(refers("export const name = 'build-gates/compile-time';"), false);
    assert.equal(refers('export const a = 1;'), false);
  });

  test('counts a module it cannot parse as a reference if it quotes the specifier (#70)', () => {
    assert.equal(refers("import { env } from 'build-gates/compile-time'; const = ;"), true);
    assert.equal(refers('const x = require("build-gates/compile-time"); const = ;'), true);
    // Only mentioned in a comment: not a reference, whatever else fails to parse.
    assert.equal(refers('// flags come from build-gates/compile-time\nconst = ;'), false);
  });
});
