// Evidence for build-gates/eslint (ADR 0012). Installs the packed package and
// ESLint into a copy of examples/eslint, lints it with the eslint command, and
// lints cases through ESLint's API: compiler diagnostics in JavaScript and
// TypeScript, gates that nesting makes always false or always true, with and
// without groups, config discovery and the config setting. Also runs
// build-gates doctor, which reads ESLint as a peer dependency.
import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

import { cleanEnv, createRoot, installedBin, prepareConsumer, runIn, removeRoot } from '../support.mjs';
import { installedVersion, spec, toolSpec } from '../hosts.mjs';

const root = await createRoot('eslint');
const run = runIn(root, cleanEnv());

/** The 1-based line and column of the first match of `pattern`. */
function at(text, pattern) {
  const index = text.indexOf(pattern);
  assert.ok(index >= 0, pattern);
  const lines = text.slice(0, index).split('\n');
  return [lines.length, lines.at(-1).length + 1];
}

const jsCases = `import { env as gate } from 'build-gates/compile-time';

export const unknown = gate('PROD', 'QA ');
export const dynamic = gate(process.env.NAME);
if (gate('DEV')) {
  if (gate('PROD')) console.log('never in a DEV build');
  if (gate('DEV', 'QA')) console.log('always in a DEV build');
  if (!gate('QA')) console.log('negated');
}
export const both = gate('DEV') && gate('QA');
export const either = gate('DEV', 'QA') || gate('QA');
export const reachable = gate('DEV') || gate('DEV', 'STAGING');
export const every = gate('DEV', 'QA', 'STAGING', 'PROD');
export const mixed = gate('DEV') && process.env.ADMIN ? gate('PROD') : gate('QA');
export const unrelated = process.env.ADMIN ? gate('DEV') : gate('QA');
if (gate('PROD')) {
  if (gate('DEV')) {
    gate('QA');
  }
}
if (!gate('DEV')) {
  gate('DEV');
}
if (gate('DEV') || gate('QA')) {
  console.log('DEV or QA');
} else {
  gate('QA');
}
`;

const tsCases = `import { env } from 'build-gates/compile-time';

export function flow(admin: boolean): string {
  if ((env('DEV', 'QA') as boolean) && admin) {
    const label: string = env('STAGING') ? 'staging' : 'test';
    return label;
  }
  return env('PROD', 'PROD') ? 'prod' : 'other';
}
`;

// Linted with groups.config.mjs, which groups the environments (ADR 0013).
const groupCases = `import { env } from 'build-gates/compile-time';

if (env('E3')) {
  if (env('DEV')) console.log('never in an E3 build');
  if (env('E3-A', 'E3-B')) console.log('always in an E3 build');
  if (env('E3-A')) console.log('in one of them');
}
if (env('TEST')) {
  env('E3');
}
export const unknown = env('E4');
export const all = env('TEST', 'E3');
`;

const direct = [
  "if (env('DEV')) run();",
  "if (!env('DEV')) run();",
  "if (user && env('DEV')) run();",
  "do run(); while (env('DEV'));",
  "if (env('DEV')) while (more()) run();",
  "env('DEV') && run();",
  "export const a = env('DEV') ? 1 : 2;",
  "export const a = env('DEV') && 1;",
  "export const a = !env('DEV') || 1;",
  "if ((env('DEV') as boolean)!) run();",
  "env('DEV');",
];
// Those that the removal cases in the semantics guide show kept, and the Vue boolean.
const indirect = [
  "while (env('DEV')) run();",
  "while (env('DEV') && more()) run();",
  "for (; !env('DEV');) run();",
  "export const a = env('DEV');",
  "const a = env('DEV'); if (a) run();",
  "export function f(on = env('DEV')) { if (on) run(); }",
  "export const features = { on: env('DEV') };",
  "export const on = () => env('DEV');",
  "export function on() { return !env('DEV'); }",
  "switch (env('DEV')) { case true: run(); }",
  "run(env('DEV'));",
  "export const a = user && env('DEV');",
  "export const a = user ? env('DEV') : false;",
  "export const a = env('DEV') as boolean;",
  "export const a = env('DEV') === true ? 1 : 2;",
];

const clean = `// Mentions build-gates/compile-time without importing it.
export const gate = (name) => name === 'DEV';
`;

try {
  await prepareConsumer({
    root, run, example: 'eslint',
    files: ['src', 'build-gates.config.js', 'eslint.config.js'],
    packages: [spec('eslint'), toolSpec('@typescript-eslint/parser'), toolSpec('typescript')],
  });
  const eslintVersion = installedVersion('eslint', root);
  const require = createRequire(join(root, 'package.json'));
  const eslintBin = join(root, 'node_modules/eslint/bin/eslint.js');

  // The example lints clean with the eslint command.
  run([eslintBin, '.']);

  // doctor reports ESLint, whose range is a union, and the optional plugin.
  const doctor = () => run([installedBin(root), 'doctor'],
    { env: { BUILD_GATES_TARGET: 'PROD' } }).output;
  const versionLine = new RegExp(`ok {4}eslint +eslint ${eslintVersion.replaceAll('.', '\\.')}, ` +
    'in the tested range \\^9\\.0\\.0 \\|\\| \\^10\\.0\\.0');
  let output = doctor();
  assert.match(output, versionLine);
  assert.match(output, /ok {4}eslint adapter +eslint\.config\.js uses build-gates\/eslint/);
  const example = await readFile(join(root, 'eslint.config.js'), 'utf8');
  await writeFile(join(root, 'eslint.config.js'), 'export default [];\n');
  output = doctor();
  assert.match(output, /skip {2}eslint adapter +eslint\.config\.js does not use the optional build-gates\/eslint/);
  await writeFile(join(root, 'eslint.config.js'), example);

  const config = await readFile(join(root, 'eslint.config.js'), 'utf8');
  await writeFile(join(root, 'eslint.config.js'), config.replace('export default [', `import parser from '@typescript-eslint/parser';

export default [
  { files: ['**/*.ts'], languageOptions: { parser } },`));
  await mkdir(join(root, 'cases'));
  await writeFile(join(root, 'cases/gates.js'), jsCases);
  await writeFile(join(root, 'cases/gates.ts'), tsCases);
  await writeFile(join(root, 'cases/clean.js'), clean);
  await writeFile(join(root, 'cases/groups.js'), groupCases);
  await writeFile(join(root, 'groups.config.mjs'), "export default { environments: ['DEV', 'QA', 'E3-A', 'E3-B'], " +
    "groups: { E3: ['E3-A', 'E3-B'], TEST: ['DEV', 'QA'] } };");

  // The eslint command fails on the cases.
  run([eslintBin, 'cases'], { fails: /build-gates\/no-unreachable-gate/ });

  const { ESLint } = await import(pathToFileURL(require.resolve('eslint')).href);
  const lint = async (file, options = {}) => {
    const [result] = await new ESLint({ cwd: root, ...options }).lintFiles([file]);
    return result.messages.map(({ ruleId, line, column, message }) => [ruleId, line, column, message]);
  };
  const expect = (text, ruleId, pattern, message) => [ruleId, ...at(text, pattern), message];

  assert.deepEqual(await lint('cases/gates.js'), [
    expect(jsCases, 'build-gates/valid-gates', "'QA '",
      '[BG102] "QA " is not a configured environment. Configured: "DEV", "QA", "STAGING", "PROD".'),
    expect(jsCases, 'build-gates/valid-gates', 'gate(process.env.NAME)',
      '[BG101] gate() takes one or more string literal arguments; found `gate(process.env.NAME)`.'),
    expect(jsCases, 'build-gates/no-unreachable-gate', "gate('PROD')) console",
      "gate('PROD') is always false here: this code is built for only \"DEV\"."),
    expect(jsCases, 'build-gates/no-redundant-gate', "gate('DEV', 'QA'))",
      "gate('DEV', 'QA') is always true here: this code is built for only \"DEV\"."),
    expect(jsCases, 'build-gates/no-unreachable-gate', "gate('QA')) console",
      "gate('QA') is always false here: this code is built for only \"DEV\"."),
    expect(jsCases, 'build-gates/no-unreachable-gate', "gate('QA');\nexport const either",
      "gate('QA') is always false here: this code is built for only \"DEV\"."),
    expect(jsCases, 'build-gates/no-unreachable-gate', "gate('QA');\nexport const reachable",
      "gate('QA') is always false here: this code is built for only \"STAGING\", \"PROD\"."),
    expect(jsCases, 'build-gates/no-redundant-gate', "gate('DEV', 'QA', 'STAGING', 'PROD')",
      "gate('DEV', 'QA', 'STAGING', 'PROD') is always true here: this code is built for every configured environment."),
    expect(jsCases, 'build-gates/no-unreachable-gate', "gate('PROD') : gate('QA')",
      "gate('PROD') is always false here: this code is built for only \"DEV\"."),
    expect(jsCases, 'build-gates/no-unreachable-gate', "gate('DEV')) {\n    gate",
      "gate('DEV') is always false here: this code is built for only \"PROD\"."),
    expect(jsCases, 'build-gates/no-unreachable-gate', "gate('DEV');\n}",
      "gate('DEV') is always false here: this code is built for only \"QA\", \"STAGING\", \"PROD\"."),
    expect(jsCases, 'build-gates/no-unreachable-gate', "gate('QA');\n}",
      "gate('QA') is always false here: this code is built for only \"STAGING\", \"PROD\"."),
  ].sort((a, b) => a[1] - b[1] || a[2] - b[2]));

  assert.deepEqual(await lint('cases/gates.ts'), [
    expect(tsCases, 'build-gates/no-unreachable-gate', "env('STAGING')",
      "env('STAGING') is always false here: this code is built for only \"DEV\", \"QA\"."),
    expect(tsCases, 'build-gates/valid-gates', "env('PROD', 'PROD')",
      '[BG101] env() names "PROD" more than once; found `env(\'PROD\', \'PROD\')`.'),
  ]);
  assert.deepEqual(await lint('cases/clean.js'), []);

  // The rules expand a group to its environments.
  const grouped = { overrideConfig: { settings: { 'build-gates': { config: 'groups.config.mjs' } } } };
  assert.deepEqual(await lint('cases/groups.js', grouped), [
    expect(groupCases, 'build-gates/no-unreachable-gate', "env('DEV')",
      "env('DEV') is always false here: this code is built for only \"E3-A\", \"E3-B\"."),
    expect(groupCases, 'build-gates/no-redundant-gate', "env('E3-A', 'E3-B')",
      "env('E3-A', 'E3-B') is always true here: this code is built for only \"E3-A\", \"E3-B\"."),
    expect(groupCases, 'build-gates/no-unreachable-gate', "env('E3');",
      "env('E3') is always false here: this code is built for only \"DEV\", \"QA\"."),
    expect(groupCases, 'build-gates/valid-gates', "'E4'",
      '[BG102] "E4" is not a configured environment or group. Configured: "DEV", "QA", "E3-A", "E3-B". Groups: "E3", "TEST".'),
    expect(groupCases, 'build-gates/no-redundant-gate', "env('TEST', 'E3')",
      "env('TEST', 'E3') is always true here: this code is built for every configured environment."),
  ]);

  // no-indirect-gate is off in the recommended config. It needs no config of environments.
  const linter = new ESLint({ cwd: root, overrideConfig: { rules: { 'build-gates/no-indirect-gate': 'error', 'build-gates/no-redundant-gate': 'off' } } });
  for (const [cases, count] of [[direct, 0], [indirect, 1]]) {
    for (const code of cases) {
      const [{ messages }] = await linter.lintText(`import { env } from 'build-gates/compile-time';\ndeclare const user: boolean, run: any;\n${code}\n`, { filePath: join(root, 'cases/one.ts') });
      assert.deepEqual(messages.map(({ ruleId, line }) => [ruleId, line]), Array(count).fill(['build-gates/no-indirect-gate', 3]), code);
    }
  }

  // The config setting selects another config; a fifth environment means
  // naming four is no longer always true.
  await writeFile(join(root, 'five.config.mjs'),
    "export default { environments: ['DEV', 'QA', 'STAGING', 'PROD', 'LOCAL'] };");
  const five = await lint('cases/gates.js', { overrideConfig: { settings: { 'build-gates': { config: 'five.config.mjs' } } } });
  assert.ok(!five.some(([, , , message]) => message.includes('every configured environment')), JSON.stringify(five));
  assert.ok(five.some(([, , , message]) => message.includes('Configured: "DEV", "QA", "STAGING", "PROD", "LOCAL"')));

  // A missing config is one BG004 on the compile-time import; the nesting
  // rules, which need the environments, report nothing.
  const missing = await lint('cases/gates.js', { overrideConfig: { settings: { 'build-gates': { config: 'missing.config.js' } } } });
  assert.equal(missing.length, 1, JSON.stringify(missing));
  assert.deepEqual(missing[0].slice(0, 3), ['build-gates/valid-gates', 1, 1]);
  assert.match(missing[0][3], /^\[BG004\] /);

  console.log(`ESLint ${eslintVersion}: doctor reports it; the example lints clean; compiler diagnostics, unreachable, redundant and indirect gates, groups, and config selection reported as expected`);
} finally {
  await removeRoot(root);
}
