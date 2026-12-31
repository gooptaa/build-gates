// Property-based tests of the compiler (issue #160). They generate modules
// around what is easy to get wrong: other bindings with the imported name,
// hoisting, missing semicolons, tokens that touch, and TypeScript syntax. For
// every module and target:
//
// - It compiles, and is never passed through unchanged.
// - Running the result does what running the source does with an ordinary
//   env() function for that target.
// - Only env() calls and the import change, byte for byte.
// - The source map gives the original position of what did not change.
//
// A module with one unsupported use must fail instead. And real modules, from
// this repository and its dependencies, must keep every byte. A failure prints
// the module and the seed that repeats it:
// PROPERTY_SEED=<seed> PROPERTY_RUNS=1 node --test packages/core/test/compile-properties.test.js
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { extname, join } from 'node:path';
import { describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { Script } from 'node:vm';

import { parse } from '@babel/parser';
import { TraceMap, originalPositionFor } from '@jridgewell/trace-mapping';

import { BuildGatesError, referencesCompileTime, transform, validateConfig } from '../src/index.js';

const config = validateConfig({ environments: ['E1', 'E2', 'E3'], groups: { LIVE: ['E2', 'E3'] } });
const members = { E1: ['E1'], E2: ['E2'], E3: ['E3'], LIVE: ['E2', 'E3'] };
const runs = Number(process.env.PROPERTY_RUNS ?? 400);
const seed = Number(process.env.PROPERTY_SEED ?? 1);
const specifier = 'build-gates/compile-time';

/** A seeded generator (mulberry32), so that a failure can be repeated. */
function random(start) {
  let state = start >>> 0;
  const next = () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), state | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return { pick: list => list[Math.floor(next() * list.length)], chance: share => next() < share, int: max => Math.floor(next() * max) };
}

/** A module's parts: the text before its import, the import, and the rest. */
function generate(start, { typescript = false, unsupported = false } = {}) {
  const { pick, chance, int } = random(start);
  // The imported name, which other bindings in the module use too.
  const gate = pick(['env', 'env', 'gate', '$env', 'env\u0301']);
  const calls = new Set();
  let labels = 0;
  let locals = 0;
  let budget = 60;

  const string = name => {
    const escaped = `\\x${name.charCodeAt(0).toString(16)}${name.slice(1)}`;
    return pick([`'${name}'`, `"${name}"`, `\`${name}\``, `'${escaped}'`, `\`${escaped}\``]);
  };
  const call = () => {
    const names = [pick(Object.keys(members))];
    if (chance(0.3)) names.push(pick(Object.keys(members).filter(name => name !== names[0])));
    const space = () => pick(['', '', '', ' ', '/* c */', '\n']);
    const callee = chance(0.1) ? `(${gate})` : gate;
    const text = `${callee}${space()}(${space()}${names.map(string).join(`${space()},${space()}`)}${chance(0.1) ? ',' : ''}${space()})`;
    calls.add(text);
    return text;
  };
  const log = value => `log('L${labels++}', ${value})`;
  const type = () => pick(['boolean', `typeof ${gate}`, `ReturnType<typeof ${gate}>`, `{ ${gate}: string }`, `(${gate}: string) => void`]);

  function expression(depth) {
    if (depth <= 0 || --budget < 0) return pick([call, call, () => String(int(9)), () => `'${gate}'`, () => `({ ${gate}: 1 }).${gate}`])();
    const e = () => expression(depth - 1);
    const forms = [
      call, call, call,
      () => log(e()), () => log(e()),
      () => `(${e()}) ? ${log(e())} : ${log(e())}`,
      () => `(${e()}) && ${log(e())}`, () => `(${e()}) || ${log(e())}`, () => `!${call()}`, () => `!(${e()})`,
      () => `typeof ${call()}`, () => `void ${call()}`, () => `[${call()}, ...[${e()}]].length`,
      // Tokens that touch the call on both sides.
      () => `(${call()}in{ true: 1 })`, () => `(${call()}instanceof Object)`, () => `(${call()}/2/1)`, () => `(${call()}?.5:1)`,
      () => `({ ${gate}: ${e()}, [${call()}]: 2, ${gate}2() { return ${e()}; } })`,
      () => `\`a\${${e()}}\${${call()}}\``,
      () => `((${parameters()}) => ${chance(0.5) ? `(${e()})` : body(depth - 1)})(${e()})`,
      () => `(${fn(depth - 1)})(${e()})`,
      () => `new (class ${pick(['', gate])} { ${gate} = ${call()}; static s = ${e()}; [${call()}]() {} static { ${log(call())}; } get g() { return ${e()}; } })().g`,
      () => `[...(function* () { yield ${call()}; yield ${log(e())}; })()].length`,
      () => `String.raw\`\${${call()}}\``, () => `(${log(1)}, ${e()})`, () => `/${gate}('E3')/.test(${e()})`,
    ];
    if (typescript) {
      forms.push(() => `(${call()}as ${type()})`, () => `(${e()} satisfies unknown)`, () => `(${call()}!)`,
        () => `((x: ${type()}): unknown => ${e()})(${call()} as never)`);
    }
    return pick(forms)();
  }

  // Bindings with the imported name, which own the calls in their scope.
  let ownParameter = false;
  function parameters() {
    ownParameter = chance(0.4);
    if (!ownParameter) return pick(['', 'a', `a = ${call()}`, `{ a = ${call()} } = {}`]);
    const local = `(...args) => ['mine', ...args].join()`;
    return pick([gate, `${gate} = ${local}`, `{ ${gate} } = { ${gate}: ${local} }`, `...${gate}`, `a = ${call()}, ${gate} = ${local}`]);
  }
  const fn = depth => `function ${pick(['', '', gate])}(${parameters()}) ${body(depth)}`;

  function body(depth) {
    const owned = ownParameter;
    ownParameter = false;
    const statements = list(depth, !owned && 'function');
    return `{\n${statements}\nreturn ${pick([call(), log(call())])}\n}`;
  }

  /** Statements, one of which can declare the imported name again. */
  function list(depth, scope) {
    const statements = Array.from({ length: 1 + int(3) }, () => statement(depth));
    if (scope && chance(0.35)) {
      const mine = `(...args) => ['mine', ...args].join()`;
      const declarations = [`let ${gate} = ${mine}`, `const { ${gate} } = { ${gate}: ${mine} }`, `function ${gate}(...args) { return args.join() }`, `class ${gate} {}`];
      if (scope === 'function') declarations.push(`var ${gate} = ${mine}`, `var ${gate}`, `for (var ${gate} = ${mine}; false;) {}`);
      statements.splice(int(statements.length + 1), 0, pick(declarations));
    }
    return statements.map(text => text + pick([';', ';', '', ' // c'])).join('\n');
  }

  function statement(depth) {
    if (depth <= 0 || --budget < 0) return log(call());
    const e = () => expression(depth - 1);
    const block = () => `{\n${list(depth - 1, 'block')}\n}`;
    const plain = () => `{\n${list(depth - 1)}\n}`;
    return pick([
      () => log(e()), () => log(e()), () => log(e()),
      () => `if (${call()}) ${block()} else ${block()}`,
      () => `if (${call()}) ${log(e())}\nelse ${log(e())}`,
      () => `if (!${call()}) ${block()}`,
      block,
      () => `for (const ${pick([gate, 'x'])} of [() => 'of']) ${block()}`,
      () => `for (let i = 0; i < 2 && ${call()}; i++) ${block()}`,
      () => `switch (${call()}) {\ncase ${call()}: ${log(e())}; break\ndefault: ${log(e())}\n}`,
      () => `try { ${log(e())}; throw () => 'caught' } catch (${gate}) ${plain()} finally ${block()}`,
      () => `${gate}: for (;;) { ${log(e())}; break ${gate} }`,
      () => { const name = `v${locals++}`; return `const ${name} = ${e()}\nlog('L${labels++}', ${name})`; },
      () => { const name = `f${locals++}`; ownParameter = false; return `function ${name}(${parameters()}) ${body(depth - 1)}\n${log(`${name}()`)}`; },
      // Lines that a missing semicolon joins to the one before.
      () => `[${call()}].forEach(x => ${log('x')})`, () => `(${log(call())})`,
      ...(typescript ? [() => `type T${locals++} = ${type()}`, () => `interface I${locals++} { ${gate}: ${type()} }`,
        () => `let t${locals++}: ${type()}`] : []),
    ])();
  }

  const imported = gate === 'env' ? pick(['env', 'env as env']) : `env as ${gate}`;
  const quote = pick(["'", '"']);
  const text = `import {${pick(['', ' '])}${imported}${pick(['', ' ', ', '])}} from ${quote}${specifier}${quote}`;
  // Imports are hoisted, so this one can come after code that uses it.
  const before = pick(['', '', '// first\n', `${log(call())}\n`]);
  let after = `\n${list(3)}\n`;
  if (unsupported) {
    const use = pick([`log(${gate})`, `${gate}?.('E3')`, `new ${gate}('E3')`, `${gate}.call(null, 'E3')`, `${gate}\`E3\``, `${gate}(...['E3'])`, `log(typeof ${gate})`,
      `log({ ${gate} })`, `${gate}('E' + 3)`, `${gate}()`, `${gate}('E9')`, `${gate}('E3', 'E3')`, `${gate} = 1`, `[${gate}] = []`, `const alias = ${gate}`,
      `import('${specifier}')`, `log(${gate}(\`\${1}\`))`, `(() => { ${gate}++ })()`, `log(class extends ${gate} {})`, `for (${gate} of []);`]);
    after += `;${pick([use, `{ ${use} }`, `if (false) { ${use} }`, `(function () { ${use} })()`, `(a => { ${use} })()`])}\n`;
  }
  return { before, imported: text + pick([';', '']), after, calls: [...calls].sort((a, b) => b.length - a.length), gate };
}

const compile = (source, target, filename) => transform(source, { filename, resolution: { config, target } });

const started = new Script('globalThis.runGenerated()');

/**
 * What a module logs, and what it throws, if anything. A generated function can
 * call itself without end: `complete` is false when the run was stopped.
 */
function execute(code, gate, implementation) {
  const events = [];
  const show = value => (typeof value === 'function' ? 'function' : JSON.stringify(value) ?? String(value));
  const log = (label, value) => { events.push(`${label} ${show(value)}`); return value; };
  // Its own scope, as a module has: the import is outside what the body declares.
  const run = new Function('log', ...(implementation ? [gate] : []), `"use strict";\nreturn (() => {\n${code}\n})()`);
  globalThis.runGenerated = () => run(log, implementation);
  let complete = true;
  try {
    started.runInThisContext({ timeout: 500 });
  } catch (error) {
    complete = error.code !== 'ERR_SCRIPT_EXECUTION_TIMEOUT';
    if (complete) events.push(`threw ${error.name}`);
  }
  // Running out of stack happens at a depth of its own.
  return { events: events.slice(0, 200), complete };
}

/** The compiled text with every change checked: `calls` became literals, and nothing else moved. */
function assertOnlyCallsChanged(source, code, calls) {
  let at = 0;
  let to = 0;
  while (at < source.length) {
    const call = calls.find(text => source.startsWith(text, at));
    const literal = call && /^ ?(?:true|false)/.exec(code.slice(to))?.[0];
    if (literal && !code.startsWith(call, to)) {
      at += call.length;
      to += literal.length;
      // The space that keeps the literal and the next word apart.
      if (code[to] === ' ' && source[at] !== ' ') to += 1;
    } else {
      assert.equal(code[to], source[at], `changed at ${at}: ${JSON.stringify(source.slice(at, at + 40))} became ${JSON.stringify(code.slice(to, to + 40))}`);
      at += 1;
      to += 1;
    }
  }
  assert.equal(code.slice(to), '');
}

function positions(text) {
  const found = new Map();
  text.split('\n').forEach((line, index) => {
    for (const match of line.matchAll(/'L\d+'/g)) found.set(match[0], { line: index + 1, column: match.index });
  });
  return found;
}

/** Name the seed and show the module when an assertion fails. */
function withModule(number, source, check) {
  try {
    check();
  } catch (error) {
    error.message = `PROPERTY_SEED=${number} PROPERTY_RUNS=1: ${error.message}\n--- module\n${source}\n---`;
    throw error;
  }
}

function verify(number, { typescript }) {
  const { before, imported, after, calls, gate } = generate(number, { typescript });
  const source = before + imported + after;
  const filename = typescript ? 'module.ts' : 'module.js';
  withModule(number, source, () => {
    assert.equal(referencesCompileTime(source, filename), true);
    for (const target of ['E1', 'E3']) {
      const result = compile(source, target, filename);
      assert.ok(result, 'passed through unchanged');
      parse(result.code, { sourceType: 'module', plugins: typescript ? ['typescript'] : [] });
      assert.equal(referencesCompileTime(result.code, filename), false);

      // The marker keeps the module a module, and the statements apart.
      const marker = 'export {};';
      const expected = before + marker + after;
      assertOnlyCallsChanged(expected, result.code, calls);

      const runnable = code => (typescript ? stripTypeScriptTypes(code) : code).replace(marker, ';');
      const actual = execute(runnable(result.code), gate);
      const wanted = execute(runnable(expected), gate, (...names) => names.some(name => members[name].includes(target)));
      const compared = actual.complete && wanted.complete ? Infinity : Math.min(actual.events.length, wanted.events.length);
      assert.deepEqual(actual.events.slice(0, compared), wanted.events.slice(0, compared), `${target}:\n${result.code}`);

      const map = new TraceMap(result.map);
      const originals = positions(source);
      for (const [label, position] of positions(result.code)) {
        const { line, column } = originalPositionFor(map, position);
        assert.deepEqual({ line, column }, originals.get(label), `the position of ${label}`);
      }
    }
  });
}

describe('compiled modules, generated (#160)', () => {
  test('JavaScript modules do what the source does, with nothing else changed', () => {
    for (let i = 0; i < runs; i++) verify(seed + i, { typescript: false });
  });

  test('TypeScript modules do what the source does, with nothing else changed', () => {
    for (let i = 0; i < runs; i++) verify(seed + i, { typescript: true });
  });

  test('a module with an unsupported use fails, wherever it is', () => {
    for (let i = 0; i < runs; i++) {
      const { before, imported, after } = generate(seed + i, { unsupported: true });
      const source = before + imported + after;
      withModule(seed + i, source, () => assert.throws(() => compile(source, 'E3', 'module.js'),
        error => error instanceof BuildGatesError && /^BG10[123]$/.test(error.code)));
    }
  });
});

/** Modules from this repository and its dependencies, up to `limit`, spread over all of them. */
function realModules(limit) {
  const root = fileURLToPath(new URL('../../..', import.meta.url));
  const found = [];
  const visit = dir => {
    let entries;
    try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const entry of entries) {
      const path = join(dir, entry.name);
      if (entry.isDirectory() && !entry.name.startsWith('.')) visit(path);
      else if (entry.isFile() && /\.(?:[cm]?[jt]s|[jt]sx)$/.test(entry.name) && !/\.d\.[cm]?ts$/.test(entry.name)) found.push(path);
    }
  };
  for (const dir of ['packages', 'fixtures', 'node_modules']) visit(join(root, dir));
  found.sort();
  const { int } = random(seed);
  return found.length <= limit ? found : Array.from({ length: limit }, () => found[int(found.length)]);
}

test('real modules keep every byte but the import and the call (#160)', () => {
  const limit = Number(process.env.PROPERTY_MODULES ?? 300);
  let checked = 0;
  for (const file of realModules(limit)) {
    const text = readFileSync(file, 'utf8');
    if (text.length > 200_000 || text.includes(specifier) || text.startsWith('#!') || text.startsWith('\ufeff')) continue;
    const name = `module${extname(file)}`;
    const added = `\n;globalThis.gated = gateForTest('E3')`;
    const source = `import { env as gateForTest } from '${specifier}';${text}${added}`;
    try {
      // A script that isn't valid as a module, or syntax Babel lacks, is not the compiler's to accept.
      parse(source, { sourceType: 'module', plugins: /tsx?$/.test(name) ? ['typescript', 'decorators-legacy'] : ['jsx'] });
    } catch { continue; }
    const { code } = compile(source, 'E3', name);
    const rest = code.replace(/^(?:;|export \{\};)/, '');
    assert.ok(rest === `${text}\n;globalThis.gated = true`, `${file} changed`);
    checked += 1;
  }
  assert.ok(checked > limit / 3, `only ${checked} modules`);
});
