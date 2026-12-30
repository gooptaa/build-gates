// A consumer on TypeScript 7, the native compiler, which has no JavaScript
// compiler API (issue #38). The workspace stays on TypeScript 6, so this
// check installs TypeScript 7 into its own project: the version is in this
// directory's package.json. Covers the RFC-001 type cases with tsc 7, and
// `build-gates doctor`'s TypeScript check, which runs tsc on TypeScript 7.
import assert from 'node:assert/strict';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { verifyConfigTypes } from '../config-types.mjs';
import { verifyEnvTypes } from '../env-types.mjs';
import { cleanEnv, createRoot, prepareConsumer, runIn } from '../support.mjs';

const here = fileURLToPath(new URL('.', import.meta.url));
const { devDependencies } = JSON.parse(await readFile(join(here, 'package.json'), 'utf8'));
const version = devDependencies.typescript;
const root = await createRoot('typescript7');
const run = runIn(root, cleanEnv());
const tsc = join(root, 'node_modules/typescript/bin/tsc');
const bin = join(root, 'node_modules/.bin/build-gates');
const tsconfig = compilerOptions => JSON.stringify({
  compilerOptions: {
    strict: true, noEmit: true, target: 'ES2022', jsx: 'preserve',
    allowImportingTsExtensions: true, verbatimModuleSyntax: true, types: [],
    allowJs: true, checkJs: true, ...compilerOptions,
  },
  files: ['index.tsx', 'flags.ts', 'build-gates.config.js'],
});

async function prepare() {
  await prepareConsumer({
    root, run, example: 'typescript7',
    from: fileURLToPath(new URL('../rfc-001/', import.meta.url)),
    files: ['flags.ts', 'index.tsx'],
    packages: [`typescript@${version}`],
  });
  assert.match(run([tsc, '--version']).stdout, new RegExp(`Version ${version.replaceAll('.', '\\.')}$`));
  await writeFile(join(root, 'build-gates.config.js'), [
    "import { defineConfig } from 'build-gates/config';",
    "export default defineConfig({ environments: ['E0', 'E1', 'E2', 'E3'] });",
  ].join('\n'));
}

async function verifyTypes() {
  // env() and the config's declarations type-check under every resolution
  // mode TypeScript 7 accepts.
  for (const mode of ['bundler', 'node16', 'nodenext']) {
    const module = mode === 'bundler' ? 'esnext' : mode;
    await writeFile(join(root, 'tsconfig.json'), tsconfig({ module, moduleResolution: mode }));
    run([tsc, '-p', '.']);
  }
  // The declaration requires at least one name.
  await writeFile(join(root, 'no-name.ts'), "import { env } from 'build-gates/compile-time';\nexport const x = env();\n");
  run([tsc, '--ignoreConfig', '--noEmit', '--strict', '--target', 'ES2022', '--module', 'esnext',
    '--moduleResolution', 'bundler', 'no-name.ts'], { fails: /no-name\.ts\(2,18\): error TS2555/ });
  await rm(join(root, 'no-name.ts'));
  console.log(`typescript ${version}: env() and the config type-check under bundler, node16 and nodenext; env() without a name fails with TS2555`);
  console.log(`typescript ${version}: ${await verifyConfigTypes(root, tsc)}`);
  console.log(`typescript ${version}: ${await verifyEnvTypes(root, tsc)}`);
}

function doctor(cwd = root, options) {
  return runIn(cwd, cleanEnv())([bin, 'doctor', '--target', 'E3'], options).output;
}

async function verifyDoctor() {
  const label = `TypeScript ${version.replaceAll('.', '\\.')}`;
  await writeFile(join(root, 'tsconfig.json'), tsconfig({ module: 'esnext', moduleResolution: 'bundler' }));
  assert.match(doctor(), new RegExp(`^ok +typescript +${label} resolves build-gates/compile-time \\(from tsc --listFilesOnly\\)$`, 'm'));

  // An import tsc cannot resolve, which --listFilesOnly does not report: no
  // empty suffix, so the shipped compile-time.d.ts is never tried.
  await writeFile(join(root, 'tsconfig.json'),
    tsconfig({ module: 'esnext', moduleResolution: 'bundler', moduleSuffixes: ['.native'] }));
  run([tsc, '-p', '.'], { fails: /error TS2307: Cannot find module 'build-gates\/compile-time'/ });
  assert.match(doctor(root, { fails: /cannot resolve/ }),
    new RegExp(`^fail +typescript +${label} cannot resolve build-gates/compile-time, which (index\\.tsx|flags\\.ts) imports`, 'm'));

  // Modes TypeScript 7 removed, and a broken config, fail with tsc's error.
  await writeFile(join(root, 'tsconfig.json'), tsconfig({ moduleResolution: 'classic' }));
  assert.match(doctor(root, { fails: /error TS5108/ }), new RegExp(`^fail +typescript +${label}: error TS5108: `, 'm'));
  await writeFile(join(root, 'tsconfig.json'), JSON.stringify({ extends: './missing.json' }));
  assert.match(doctor(root, { fails: /error TS5083/ }), new RegExp(`^fail +typescript +${label}: error TS5083: `, 'm'));

  // A project with no source that imports the specifier yet: read from the config.
  const plain = join(root, 'plain');
  await mkdir(plain);
  await writeFile(join(plain, 'index.ts'), 'export const plain = 1;\n');
  await writeFile(join(plain, 'tsconfig.json'), JSON.stringify({ compilerOptions: { module: 'nodenext' } }));
  assert.match(doctor(plain), new RegExp(`^ok +typescript +${label} uses moduleResolution nodenext, which resolves build-gates/compile-time; no source imports it yet`, 'm'));
  console.log(`typescript ${version}: doctor resolved the import through tsc, read the config when nothing imports it, and failed on an unresolved import, removed modes and broken configs`);
}

try {
  await prepare();
  await verifyTypes();
  await verifyDoctor();
} finally {
  await rm(root, { recursive: true, force: true });
}
