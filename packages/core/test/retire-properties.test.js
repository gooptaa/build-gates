// Random programs, run before and after `retire`: they have to do the same.
// RETIRE_RUNS and RETIRE_SEED run more, or one again.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import vm from 'node:vm';

import { retire } from '../src/index.js';

const runs = Number(process.env.RETIRE_RUNS ?? 3000);
const first = Number(process.env.RETIRE_SEED ?? 1);
const IMPORT = "import { env } from 'build-gates/compile-time';\n";
const resolution = { config: { environments: ['old', 'qa', 'prod'] }, target: 'qa' };

function program(seed) {
  let state = seed * 2654435761 % 4294967296;
  const next = n => {
    state = (Math.imul(state ^ (state >>> 15), 2246822519) + 0x9e3779b9) >>> 0;
    return ((state ^ (state >>> 13)) >>> 0) % n;
  };
  const pick = list => list[next(list.length)];
  let names = 0;
  const gate = () => pick(["env('old')", "env('old')", "env('old')", "env('old', 'qa')", "env('qa')", "env( 'prod', 'old' )"]);
  const expression = depth => (depth > 3 ? pick([gate, () => `v(${next(9)})`, () => `${next(3)}`, () => "''"])() : pick([
    gate, gate, () => `v(${next(9)})`, () => `!${operand(depth)}`, () => `${operand(depth)} && ${operand(depth)}`,
    () => `${operand(depth)} || ${operand(depth)}`, () => `${operand(depth)} ? ${expression(depth + 1)} : ${expression(depth + 1)}`,
    () => `(${expression(depth + 1)}, ${expression(depth + 1)})`, () => `v(${expression(depth + 1)})`, () => `(() => ${pick([`(${expression(depth + 1)})`, `{ return ${expression(depth + 1)}; }`, `(${operand(depth)} ? { a: 1 } : [2])`])})()`,
    () => `${operand(depth)} + ${operand(depth)}`, () => `[${expression(depth + 1)}][0]`, () => `(${operand(depth)} ? { a: ${expression(depth + 1)} } : {}).a`,
    () => `\`t\${${expression(depth + 1)}}\``, () => `(g = ${expression(depth + 1)})`, () => `(${operand(depth)} ?? ${operand(depth)})`,
    () => `${gate()} ? g = ${expression(depth + 1)} : v(1)`, () => `(${gate()} && (() => ${next(5)}))`, () => `typeof ${operand(depth)}`,
    () => `(${gate()} ? o.m : o.n)()`, () => `(${gate()} && o.m || o.n)\`x\``, () => `delete (${gate()} ? o.x : o.y)`,
  ])());
  const operand = depth => { const text = expression(depth + 1); return /^(?:v\(\d\)|env\([^)]*\)|\d)$/.test(text) ? text : `(${text})`; };
  const body = (depth, pad) => pick([() => `{\n${statements(depth + 1, `${pad}  `)}${pad}}`, () => `{\n${statements(depth + 1, `${pad}  `)}${pad}}`,
    () => simple(depth), () => `{ ${simple(depth)} }`, () => '{}', () => ';', () => `{ ${simple(depth)} // end\n${pad}}`])();
  const simple = depth => pick([() => `v(${expression(depth)});`, () => `g = ${expression(depth)};`, () => `${expression(1).replace(/^(?=\{|function)/, '0, ')};`,
    () => `${gate()} && v(${next(9)});`, () => `${gate()} ? v(1) : v(2);`])();
  const statement = (depth, pad) => (depth > 3 ? simple(depth) : pick([
    () => simple(depth), () => simple(depth),
    () => `if (${pick([gate(), expression(2)])}) ${body(depth, pad)}`, () => `if (${gate()}) ${body(depth, pad)} else ${body(depth, pad)}`,
    () => `if (${expression(2)}) ${body(depth, pad)} else if (${pick([gate(), expression(2)])}) ${body(depth, pad)}${pick(['', ` else ${body(depth, pad)}`])}`,
    () => `{ const ${pick(['a', 'b'])} = ${expression(2)}; v(typeof a); }`, () => `if (${gate()}) {\n${pad}  let a = 1;\n${pad}  v(a);\n${pad}}`,
    () => `if (${gate()}) {\n${pad}  const c${++names} = 1;\n${pad}  v(c${names});\n${pad}}`, () => `if (${gate()}) { var h = 1; }\n${pad}v(typeof h);`,
    () => `for (const i of [1, 2]) ${body(depth, pad)}`, () => `if (v(1)) if (${gate()}) ${body(depth, pad)} else ${body(depth, pad)}`,
    () => `switch (1) { case 1: ${statement(depth + 1, pad)} default: ${statement(depth + 1, pad)} }`, () => `v(0)\n${pad}${gate()} && v(3)\n${pad}[4].forEach(v)`,
    () => `g = {}\n${pad}if (${gate()}) [7].forEach(v)`,
    () => `v(0)\n${pad}if (${gate()}) [5].forEach(v)\n${pad}else (v)(6)`, () => `function f${++names}() {\n${statements(depth + 1, `${pad}  `)}${pad}  return ${expression(2)};\n${pad}}\n${pad}v(f${names}());`,
  ])());
  const statements = (depth, pad) => Array.from({ length: 1 + next(3) }, () => `${pad}${pick(['', '', '// note\n'.concat(pad)])}${statement(depth, pad)}\n`).join('');
  return statements(0, '');
}

/** Everything a program does, with `env` as it is after the change. */
function run(code, target, value) {
  const log = [];
  const sandbox = { o: { x: 1, y: 2, m() { return this === undefined ? 'none' : typeof this.x; }, n() { return this === undefined; } }, g: 0, v: x => { log.push(typeof x === 'function' ? 'function' : JSON.stringify(x)); return x; },
    env: (...names) => names.some(name => (name === 'old' ? value : name === target)) };
  try {
    vm.runInNewContext(`(function () { 'use strict';\n${code}\n})()`, sandbox, { timeout: 1000 });
  } catch (error) {
    log.push(error.name);
  }
  return [...log, String(JSON.stringify(sandbox.g))];
}

test(`${runs} random programs do the same after a name is retired`, () => {
  let compared = 0;
  for (let seed = first; seed < first + runs; seed++) {
    const code = program(seed);
    try {
      new vm.Script(`(function () { 'use strict';\n${code}\n})`);
    } catch {
      continue;
    }
    for (const value of [false, true]) {
      const result = retire(IMPORT + code, { filename: 'a.js', resolution, names: new Set(['old']), value });
      if (!result) continue;
      compared += 1;
      assert.ok(!/env\([^)]*'old'/.test(result.code), `seed ${seed}, ${value}: a call still names it\n${code}\n=>\n${result.code}`);
      const after = result.code.replace(IMPORT, '').replace(/^export \{\};\n/, '');
      for (const target of ['qa', 'prod']) {
        assert.deepEqual(run(after, target, value), run(code, target, value), `RETIRE_SEED=${seed}, ${value}, for ${target}\n${code}\n=>\n${after}`);
      }
    }
  }
  assert.ok(compared > runs / 2, `only ${compared} compared`);
});
