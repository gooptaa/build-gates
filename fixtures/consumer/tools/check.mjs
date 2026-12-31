// Build tools that run a supported bundler (issue #154): Rsbuild, Rslib, tsdown,
// tsup and Rolldown, with the configs in docs/guide/more-bundlers.md. Each has to
// build both environments, and fail without the plugin. The library tools leave
// a dependency's imports in their output, so this also checks when they do.
import assert from 'node:assert/strict';
import { mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { toolSpec } from '../hosts.mjs';
import { cleanEnv, createRoot, prepareConsumer, removeRoot, resolutionError, runIn } from '../support.mjs';

const root = await createRoot('tools');
const run = runIn(root, { ...cleanEnv(), NO_COLOR: '1' });
const { devDependencies: versions } = JSON.parse(await readFile(new URL('package.json', import.meta.url), 'utf8'));
const guide = await readFile(fileURLToPath(new URL('../../../docs/guide/more-bundlers.md', import.meta.url)), 'utf8');
const pluginLine = /^.*(?:BuildGatesPlugin|buildGates)\b.*\n/gm;

/** `external` is what makes a library tool bundle a dependency, as the guide says. */
const tools = {
  '@rsbuild/core': { config: 'rsbuild.config.js', args: ['build'] },
  rolldown: { config: 'rolldown.config.js', args: ['--config', 'rolldown.config.js'] },
  '@rslib/core': { config: 'rslib.config.js', args: ['build'], formats: 2, bundled: ["format: 'esm'", "autoExternal: false, format: 'esm'"], all: ["format: 'cjs'", "autoExternal: false, format: 'cjs'"] },
  tsdown: { config: 'tsdown.config.js', args: [], formats: 2, bundled: ['export default {', "export default {\n  deps: { alwaysBundle: ['build-gates/compile-time'] },"] },
  tsup: { config: 'tsup.config.js', args: [], formats: 2, bundled: ['export default {', "export default {\n  noExternal: ['build-gates/compile-time'],"] },
};

async function build(name, config, { target = 'qa', fails } = {}) {
  await rm(join(root, 'dist'), { recursive: true, force: true });
  await writeFile(join(root, tools[name].config), config);
  const { bin } = JSON.parse(await readFile(join(root, 'node_modules', name, 'package.json'), 'utf8'));
  const { output } = run([join(root, 'node_modules', name, typeof bin === 'string' ? bin : bin[name.replace(/^@(\w+)\/core$/, '$1')]), ...tools[name].args],
    { env: { BUILD_GATES_TARGET: target }, fails });
  if (fails) return { output };
  const files = (await readdir(join(root, 'dist'), { recursive: true, withFileTypes: true })).filter(entry => entry.isFile())
    .map(entry => join(entry.parentPath, entry.name));
  const code = files.filter(file => /\.[cm]?js$/.test(file));
  const manifest = files.find(file => file.endsWith('build-gates.json'));
  return {
    output, codeFiles: code.length,
    text: (await Promise.all(code.map(file => readFile(file, 'utf8')))).join('\n'),
    manifest: manifest && JSON.parse(await readFile(manifest, 'utf8')),
  };
}

/** How package.json names build-gates decides what a library tool does with its import. */
async function dependOn(kind) {
  const file = join(root, 'package.json');
  const { dependencies: _d, devDependencies: _dev, peerDependencies: _peer, ...pkg } = JSON.parse(await readFile(file, 'utf8'));
  await writeFile(file, JSON.stringify({ ...pkg, version: '1.0.0', [kind]: { 'build-gates': '*' } }));
}

try {
  await prepareConsumer({
    root, run, example: 'vite', files: [], pinned: [...Object.entries(versions).map(([name, version]) => `${name}@${version}`), toolSpec('typescript')],
  });
  await mkdir(join(root, 'src'), { recursive: true });
  await writeFile(join(root, 'build-gates.config.js'), "export default { environments: ['qa', 'prod'] };\n");
  await writeFile(join(root, 'src/index.ts'), "import { env } from 'build-gates/compile-time';\n" +
    "export const flow: string = env('qa') ? 'QA_FLOW' : 'PROD_FLOW';\nif (env('prod')) console.log('PROD_BLOCK');\nconsole.log(flow);\n");
  const shown = Object.fromEntries([...guide.matchAll(/^```js\n(\/\/ (\S+)\n[\s\S]*?)^```$/gm)].map(([, code, file]) => [file, code]));

  for (const [name, { config: file, formats = 1, bundled, all }] of Object.entries(tools)) {
    const config = shown[file];
    assert.ok(config, `docs/guide/more-bundlers.md shows no ${file}`);
    const without = config.replace(pluginLine, '').replace(/^ {2}tools: \{[\s\S]*?^ {2}\},\n/m, '');
    assert.ok(!/build-?gates/i.test(without.replace('build-gates/compile-time', '')) && without !== config, without);

    await dependOn('devDependencies');
    for (const [target, own, other] of [['qa', 'QA_FLOW', 'PROD_'], ['prod', 'PROD_BLOCK', 'QA_FLOW']]) {
      const { text, manifest, codeFiles } = await build(name, config, { target });
      assert.ok(text.includes(own) && !text.includes(other) && !text.includes('build-gates/compile-time'), `${name} ${target}\n${text}`);
      assert.equal(codeFiles, formats, name);
      assert.deepEqual([manifest.target, manifest.outputs.length], [target, formats], name);
    }
    await build(name, config, { target: '', fails: /BG001/ });
    await build(name, without, { fails: resolutionError });
    if (!bundled) {
      console.log(`${name} ${versions[name]}: both environments built; no target, and no plugin, failed`);
      continue;
    }

    // As a peer dependency, which a library that publishes its env() calls
    // has, the import stays in the output, and the build passes.
    await dependOn('peerDependencies');
    assert.ok((await build(name, without)).text.includes('build-gates/compile-time'), name);
    assert.ok((await build(name, config)).text.includes('QA_FLOW'), name);
    const strict = [bundled, all].filter(Boolean).reduce((text, [from, to]) => text.replace(from, to), without);
    assert.notEqual(strict, without);
    await build(name, strict, { fails: resolutionError });
    console.log(`${name} ${versions[name]}: both environments built in both formats; no target, and no plugin, failed; as a peer dependency, the import stayed without the plugin, and failed when bundled`);
  }

  // What the guide says about tsup's default, and Rslib without bundling.
  await dependOn('devDependencies');
  const plain = await build('tsup', shown['tsup.config.js'].replace(/^ {2}minify: true,.*\n/m, ''));
  assert.ok(plain.text.includes('PROD_FLOW') && plain.text.includes('QA_FLOW'));
  const unbundled = shown['rslib.config.js'].replaceAll('{ format:', '{ bundle: false, format:');
  assert.ok((await build('@rslib/core', unbundled.replace(pluginLine, '').replace(/^ {2}tools: \{[\s\S]*?^ {2}\},\n/m, ''))).text.includes('build-gates/compile-time'));
  console.log('tools: tsup kept both branches of an expression without minify; Rslib with bundle: false passed without the plugin');
} finally {
  await removeRoot(root);
}
