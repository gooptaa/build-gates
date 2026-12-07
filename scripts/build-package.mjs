// Copy the shared core into the build-gates package so applications install
// one package (ADR 0004). Runs before packing and before the consumer tests.
import assert from 'node:assert/strict';
import { cp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

const path = relative => fileURLToPath(new URL(`../${relative}`, import.meta.url));
const readJson = async relative => JSON.parse(await readFile(path(relative), 'utf8'));

export async function buildPackage() {
  const core = await readJson('packages/core/package.json');
  const pkg = await readJson('packages/build-gates/package.json');

  // The published version is build-gates's; the manifest reports core's.
  assert.equal(core.version, pkg.version,
    `packages/core is ${core.version} but packages/build-gates is ${pkg.version}: set both`);

  // The copied core resolves its dependencies through build-gates.
  for (const [name, version] of Object.entries(core.dependencies ?? {})) {
    assert.equal(pkg.dependencies?.[name], version,
      `packages/build-gates must depend on ${name}@${version} exactly, as packages/core does`);
  }

  const vendor = path('packages/build-gates/vendor/core');
  await rm(vendor, { recursive: true, force: true });
  await mkdir(vendor, { recursive: true });
  await cp(path('packages/core/src'), `${vendor}/src`, { recursive: true });
  await writeFile(`${vendor}/package.json`,
    `${JSON.stringify({ private: true, type: 'module', version: core.version }, null, 2)}\n`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await buildPackage();
