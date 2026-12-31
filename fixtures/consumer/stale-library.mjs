// A library in node_modules compiled again without a version change (issue
// #133). Webpack and Rspack treat a package there as unchanged while its
// version is, so a cache or a watch session can restore the module they read
// before, for another target, beside a build-gates.json that names this one.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const outdated = /\[BG302\][^]*restored this module from its cache, from before the library was compiled again for "E3"/;

/**
 * @param {{ host: string, root: string, bundler: Function, cache(directory: string): object }} options
 */
export async function verifyStaleLibrary({ host, root, bundler, cache }) {
  const { BuildGatesPlugin } = await import(pathToFileURL(createRequire(join(root, 'package.json')).resolve('build-gates/webpack')).href);
  const dir = join(root, 'node_modules/@acme/stale');
  const appEntry = join(root, 'src/uses-stale.js');
  const manifest = join(dir, 'dist/build-gates.json');
  await mkdir(join(root, 'stale-src'), { recursive: true });
  await mkdir(dir, { recursive: true });
  await writeFile(join(root, 'stale-src/index.js'), "import { env } from 'build-gates/compile-time';\n" +
    "export const text = () => (env('E3') ? 'lib for E3' : 'lib for E2');\n");
  await writeFile(join(dir, 'package.json'), '{ "name": "@acme/stale", "version": "1.0.0", "main": "./dist/index.js" }');
  await writeFile(appEntry, "import { text } from '@acme/stale';\nconsole.log(text());\n");

  const errorsOf = (error, stats) => (error ? String(error.stack ?? error) : stats.hasErrors() ? stats.toString('errors-only') : '');
  const shared = { context: root, target: 'node', devtool: false };
  const run = options => new Promise((resolve, reject) => {
    const compiler = bundler({ ...shared, ...options });
    compiler.run((error, stats) => {
      const errors = errorsOf(error, stats);
      compiler.close(closing => (closing ? reject(closing) : resolve(errors)));
    });
  });
  // Production mode moves the stamp comment to a license file, so only the
  // manifest names the library's target.
  const library = async target => {
    assert.equal(await run({
      mode: 'production', cache: false, entry: './stale-src/index.js',
      output: { path: join(dir, 'dist'), filename: 'index.js', library: { type: 'commonjs2' } },
      plugins: [new BuildGatesPlugin({ target })],
    }), '');
  };
  const appOptions = (name, cacheOptions) => ({
    mode: 'development', cache: cacheOptions, entry: appEntry,
    // Webpack's default is the node_modules it is installed in, as an app's
    // is; here it runs from the workspace. Rspack's default matches any.
    ...(host === 'webpack' ? { snapshot: { managedPaths: [join(root, 'node_modules')] } } : {}),
    output: { path: join(root, `out/stale-${name}`), filename: 'main.cjs' },
    plugins: [new BuildGatesPlugin({ target: 'E3' })],
  });
  const outputOf = name => spawnSync(process.execPath, [join(root, `out/stale-${name}/main.cjs`)], { encoding: 'utf8' }).stdout.trim();
  const app = async name => {
    const errors = await run(appOptions(name, cache(join(root, `.stale-cache-${name}`))));
    return errors || outputOf(name);
  };
  /** The hosts may read the library again, but must not ship its old code. */
  const assertNotStale = (result, message) => {
    if (result !== 'lib for E3') assert.match(result, outdated, message);
    return result === 'lib for E3' ? 'read again' : 'BG302';
  };

  // Another target's library fails; once it is compiled for this one, the
  // build must not restore the module that the failed build cached.
  await library('E2');
  assert.match(await app('failed'), /\[BG302\][^]*compiled by Build Gates for "E2"/);
  await library('E3');
  const afterFailure = assertNotStale(await app('failed'), `${host}: after a failed build`);

  // While the library is compiled again, its manifest can be missing or half
  // written: a module restored from before is still the other target's.
  await library('E2');
  assert.match(await app('partial'), /\[BG302\][^]*compiled by Build Gates for "E2"/);
  await library('E3');
  const whole = await readFile(manifest, 'utf8');
  for (const partial of ['', whole.slice(0, whole.length / 2)]) {
    await writeFile(manifest, partial);
    const result = await app('partial');
    if (result !== 'lib for E3') assert.match(result, /\[BG302\][^]*from before the library lost the build-gates\.json/, `${host}: a half-written manifest`);
  }
  await writeFile(manifest, whole);

  // The same after a build that passed because the library had no manifest.
  await library('E2');
  await rm(manifest);
  assert.equal(await app('unrecorded'), 'lib for E2');
  await library('E3');
  const afterUnrecorded = assertNotStale(await app('unrecorded'), `${host}: after a build without the library's manifest`);
  await rm(join(root, '.stale-cache-unrecorded'), { recursive: true, force: true });
  assert.equal(await app('unrecorded'), 'lib for E3', `${host}: with the cache deleted`);
  // An unchanged library is restored and accepted.
  assert.equal(await app('unrecorded'), 'lib for E3', `${host}: an unchanged library`);

  // In one watch session.
  await library('E2');
  const compiler = bundler({ ...shared, ...appOptions('watch', host === 'webpack' ? { type: 'memory' } : true) });
  const results = [];
  let notify = () => {};
  const watching = compiler.watch({ aggregateTimeout: 50 }, (error, stats) => {
    results.push(errorsOf(error, stats) || outputOf('watch'));
    notify();
  });
  const next = async count => {
    const timeout = setTimeout(() => { results.length = count; notify(); }, 30_000);
    while (results.length < count) await new Promise(resolve => { notify = resolve; });
    clearTimeout(timeout);
    return results[count - 1];
  };
  let inWatch;
  try {
    assert.match(await next(1) ?? 'timed out', /\[BG302\][^]*compiled by Build Gates for "E2"/);
    await library('E3');
    const seen = results.length;
    await writeFile(appEntry, "import { text } from '@acme/stale';\nconsole.log(text()); // edited\n");
    // The watcher can also build while the library is being written.
    let result = await next(seen + 1) ?? 'timed out';
    if (/from before the library lost the build-gates\.json/.test(result)) result = await next(seen + 2) ?? 'timed out';
    inWatch = assertNotStale(result, `${host}: in a watch session`);
  } finally {
    await new Promise(resolve => { watching.close(resolve); });
  }
  console.log(`${host} stale library: a library compiled again for the build's target did not ship its old code (after a failed build: ${afterFailure}; after an unrecorded one: ${afterUnrecorded}; in watch: ${inWatch}); deleting the cache recovered`);
}
