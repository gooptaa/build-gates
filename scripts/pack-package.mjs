// Pack build-gates as it is published (ADR 0011): the shared core copied in,
// the repository's LICENSE added, and the file list checked. The fixtures
// install this tarball, and the release workflow publishes it.
//
//   node scripts/pack-package.mjs [directory]   prints the tarball's path
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cp, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { buildPackage } from './build-package.mjs';

const repo = fileURLToPath(new URL('../', import.meta.url));

/** Run npm, through the npm that runs this script when there is one. */
export function npm(args, { cwd } = {}) {
  const cli = process.env.npm_execpath;
  const [command, prefix] = cli?.endsWith('.js') ? [process.execPath, [cli]] : ['npm', []];
  const result = spawnSync(command, [...prefix, ...args], {
    cwd, encoding: 'utf8', shell: !cli && process.platform === 'win32',
  });
  assert.ifError(result.error);
  assert.equal(result.status, 0, `npm ${args.join(' ')} failed:\n${result.stdout}${result.stderr}`);
  return result.stdout;
}

/** Every file a published build-gates must contain, from package.json `files`. */
export async function requiredFiles() {
  const pkg = JSON.parse(await readFile(join(repo, 'packages/build-gates/package.json'), 'utf8'));
  return [
    'package.json',
    ...pkg.files.filter(name => name !== 'vendor'),
    'vendor/core/package.json',
    'vendor/core/src/index.js',
    'vendor/core/src/compile.js',
    'vendor/core/src/node-version.js',
  ];
}

/**
 * Check a packed file list: everything required is present, and nothing else
 * is, such as tests, dependencies, or environment files.
 */
export async function checkPackedFiles(paths) {
  // Tarballs not made by npm may list directories too.
  const files = paths.filter(path => path !== '' && !path.endsWith('/'));
  const required = await requiredFiles();
  for (const file of required) assert.ok(files.includes(file), `the package is missing ${file}`);
  const allowed = file => required.includes(file) || /^vendor\/core\/src\/[\w-]+\.js$/.test(file);
  const extra = files.filter(file => !allowed(file));
  assert.deepEqual(extra, [], `the package contains unexpected files: ${extra.join(', ')}`);
}

/** Pack build-gates into `directory`; returns npm's description of the tarball. */
export async function packPackage(directory) {
  await buildPackage();
  // npm pack --pack-destination does not create the directory.
  await mkdir(resolve(directory), { recursive: true });
  const staging = await realpath(await mkdtemp(join(tmpdir(), 'build-gates-pack-')));
  try {
    const packageDir = join(staging, 'build-gates');
    await cp(join(repo, 'packages/build-gates'), packageDir, {
      recursive: true, filter: source => basename(source) !== 'node_modules',
    });
    await cp(join(repo, 'LICENSE'), join(packageDir, 'LICENSE'));
    // npm shows this README for this version, so link the docs of its tag, not
    // main's, which can describe unreleased behavior (issue #144).
    const readme = join(packageDir, 'README.md');
    const { version } = JSON.parse(await readFile(join(packageDir, 'package.json'), 'utf8'));
    await writeFile(readme, (await readFile(readme, 'utf8')).replaceAll('/blob/main/', `/blob/v${version}/`));
    // --ignore-scripts: prepack would rebuild the core from a path that the
    // staging copy does not have; buildPackage() above already did.
    const [packed] = JSON.parse(npm(['pack', packageDir, '--pack-destination', resolve(directory),
      '--ignore-scripts', '--json'], { cwd: staging }));
    await checkPackedFiles(packed.files.map(({ path }) => path));
    return { ...packed, tarball: join(resolve(directory), packed.filename) };
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { tarball, integrity } = await packPackage(process.argv[2] ?? '.');
  console.error(`Packed ${tarball}\n${integrity}`);
  console.log(tarball);
}
