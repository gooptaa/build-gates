// Rules of the compiler that the other suites ran without noticing when they
// were broken, as mutation tests showed (issue #167).
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import { BuildGatesError, referencesCompileTime, stampComment, targetStamp, transform } from '../src/index.js';

const resolution = { config: { environments: ['E0', 'E2', 'E3'], groups: { LATE: ['E2', 'E3'] } }, target: 'E3', configDigest: 'sha256:x' };
const compile = (source, filename = 'a.js', options = {}) => transform(source, { filename, resolution, sourceMap: false, ...options });
const failure = (source, filename) => {
  try {
    compile(source, filename);
  } catch (error) {
    assert.ok(error instanceof BuildGatesError, String(error));
    return error;
  }
  return assert.fail(`compiled: ${source}`);
};
const IMPORT = "import { env } from 'build-gates/compile-time';\n";
/** Something else named env: the compiler then has to work out scopes. */
const SCOPES = '\nexport const inner = env => env;';

describe('the specifier', () => {
  const uses = {
    'require()': specifier => `const g = require(${specifier});`,
    'import()': specifier => `const g = import(${specifier});`,
    'import =': specifier => `import g = require(${specifier});`,
  };
  for (const [name, use] of Object.entries(uses)) {
    test(`${name} is rejected`, () => {
      for (const specifier of ["'build-gates/compile-time'", ...(name === 'import =' ? [] : ['`build-gates/compile-time`'])]) {
        const error = failure(use(specifier), 'a.ts');
        assert.equal(error.code, 'BG103');
        assert.ok(referencesCompileTime(use(specifier), 'a.ts'), specifier);
      }
    });
    test(`${name} of another module is not`, () => {
      const text = `log('build-gates/compile-time');\n${use("'other'")}\n`;
      assert.equal(compile(text, 'a.ts'), null);
      assert.equal(referencesCompileTime(text, 'a.ts'), false);
      // Beside a use of the API, in both ways the compiler works.
      for (const extra of ['', SCOPES]) assert.ok(compile(`${IMPORT}log(env('E3'));\n${text}${extra}`, 'a.ts').code.includes(use("'other'")));
      if (name !== 'import =') assert.ok(compile(`${IMPORT}log(env('E3'));\n${use('`other`')}`, 'a.ts').code.includes('`other`'));
    });
  }

  test('as an argument of any other call, it is a string', () => {
    for (const call of ["load('build-gates/compile-time')", "module.require('build-gates/compile-time')", 'require(`build-gates/compile-time/${x}`)',
      "require('x', 'build-gates/compile-time')", "((require) => require('build-gates/compile-time'))(x => x)"]) {
      assert.equal(compile(`${call};`)?.code ?? `${call};`, `${call};`, call);
      assert.ok(compile(`${IMPORT}log(env('E3'));\n${call};${SCOPES}`).code.includes(call), call);
    }
  });
});

describe('type-only uses', () => {
  const erased = ["import type { env } from 'build-gates/compile-time';", "import { type env } from 'build-gates/compile-time';",
    "export type { env } from 'build-gates/compile-time';", "export { type env } from 'build-gates/compile-time';", "export type * from 'build-gates/compile-time';"];
  const kept = [IMPORT, "import 'build-gates/compile-time';", "import * as g from 'build-gates/compile-time';", "import { type a, env } from 'build-gates/compile-time';",
    "export { env } from 'build-gates/compile-time';", "export { type a, env } from 'build-gates/compile-time';", "export * from 'build-gates/compile-time';"];

  test('runtimeOnly leaves out what a host erases, and nothing else', () => {
    for (const source of erased) {
      assert.equal(referencesCompileTime(source, 'a.ts'), true, source);
      assert.equal(referencesCompileTime(source, 'a.ts', { runtimeOnly: true }), false, source);
    }
    for (const source of kept) {
      for (const runtimeOnly of [true, false]) assert.equal(referencesCompileTime(source, 'a.ts', { runtimeOnly }), true, source);
      // One that is erased does not hide one that is not.
      assert.equal(referencesCompileTime(`${erased[0]}\n${erased[2]}\n${source}`, 'a.ts', { runtimeOnly: true }), true, source);
    }
  });

  test('a type-only re-export is removed beside code that needs scopes', () => {
    for (const source of erased.slice(2)) {
      const { code } = compile(`${IMPORT}${source}\nlog(env('E3'));${SCOPES}`, 'a.ts');
      assert.ok(!code.includes('build-gates/compile-time') && code.includes('log(true)'), code);
    }
  });
});

describe('errors', () => {
  test('all of a module\'s, in the order of the source', () => {
    const source = `${IMPORT}log(env('E9'), env('E8'));\nlog(env);\nexport { env as e };\nimport 'build-gates/compile-time';\nenv();\n`;
    const { code, line, diagnostics } = failure(source);
    assert.deepEqual([code, line], ['BG102', 2]);
    assert.deepEqual(diagnostics.map(item => [item.code, item.line, item.column]),
      [['BG102', 2, 9], ['BG102', 2, 20], ['BG103', 3, 5], ['BG103', 4, 10], ['BG103', 5, 1], ['BG101', 6, 1]]);
  });

  test('say what was imported', () => {
    for (const [clause, pattern] of [['* as g', /a namespace import of/], ['g', /a default import of/], ['{ other }', /the export "other" of/], ["{ 'a b' as g }", /the export "a b" of/]]) {
      assert.match(failure(`import ${clause} from 'build-gates/compile-time';`).message, pattern);
    }
  });

  test('quote the code on one line, cut to 60 characters', () => {
    const quoted = argument => /found `(.*)`/.exec(failure(`${IMPORT}env(${argument});`).message)[1];
    assert.equal(quoted('a,\n    b'), 'env(a, b)');
    const exactly = 'a'.repeat(60 - 'env()'.length);
    assert.equal(quoted(exactly), `env(${exactly})`);
    assert.equal(quoted(`${exactly}b`), `env(${exactly}b)`.slice(0, 57) + '...');
  });

  test('a module that does not parse, at its line and column', () => {
    const { code, line, column } = failure(`${IMPORT}const = 1;`);
    assert.deepEqual([code, line, column], ['BG104', 2, 7]);
  });
});

describe('the output', () => {
  test('a value never joins the word beside it', () => {
    const body = "return(env)('E3')";
    assert.equal(compile(`${IMPORT}function f() { ${body} }`).code, 'export {};\nfunction f() { return true }');
    assert.match(compile(`${IMPORT}log(env('E2')in x);`).code, /log\(false in x\)/);
    assert.equal(compile(`(env)('E3');\n${IMPORT}`).code.split('\n')[0], 'true;');
  });

  test('import attributes in the old form, however they are spaced', () => {
    for (const statement of ["import a from'./a.json'assert{type:'json'};", "import a from  './a.json'  assert  {type:'json'};", "export { default } from './a.json' assert { type: 'json' };"]) {
      assert.ok(compile(`${IMPORT}log(env('E3'));\n${statement}`).code.includes(statement), statement);
    }
  });

  test('the stamp has a line of its own at the end', () => {
    const stamp = targetStamp(resolution);
    for (const end of ['', '\n']) {
      assert.ok(compile(`${IMPORT}\nlog(env('E3'));${end}`, 'a.js', { stamp }).code.endsWith(`log(true);\n${stampComment(stamp)}\n`), JSON.stringify(end));
    }
    assert.ok(!compile(`${IMPORT}log(env('E3'));`).code.includes('bg1:'));
  });

  test('an error from onCall is the caller\'s own', () => {
    const own = new Error('mine');
    assert.throws(() => compile(`${IMPORT}log(env('E3'));`, 'a.js', { onCall: () => { throw own; } }), error => error === own);
  });

  test('onCall gets each call, with the environments where it is true', () => {
    for (const extra of ['', SCOPES]) {
      const calls = [];
      compile(`${IMPORT}log(env('E3'));\n  env('E0', 'LATE'); env('LATE');${extra}`, 'a.js', { onCall: call => calls.push(call) });
      assert.deepEqual(calls.sort((a, b) => a.line - b.line || a.column - b.column), [
        { names: ['E3'], environments: ['E3'], line: 2, column: 5 },
        { names: ['E0', 'LATE'], environments: ['E0', 'E2', 'E3'], line: 3, column: 3 },
        { names: ['LATE'], environments: ['E2', 'E3'], line: 3, column: 22 },
      ]);
    }
  });
});
