// Vue and Svelte components with Vite (issue #151): the setup guide's code, every
// place that env() can be in a component, in browser and server builds, the dev
// server and Vitest, and the forms the guide warns about, which ship both sides.
import assert from 'node:assert/strict';
import { cp, mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { hostSetName, spec } from '../hosts.mjs';
import { cleanEnv, createRoot, prepareConsumer, removeRoot, repo, resolutionError, runIn } from '../support.mjs';

const root = await createRoot('components');
const run = runIn(root, { ...cleanEnv(), NO_COLOR: '1' });
const { devDependencies: versions } = JSON.parse(await readFile(new URL('package.json', import.meta.url), 'utf8'));
const guide = await readFile(fileURLToPath(new URL('../../../docs/guide/components.md', import.meta.url)), 'utf8');
/** The page's code, each block by the path in its first line. */
const shown = Object.fromEntries([...guide.matchAll(/^```\w+\n(?:\/\/|<!--) (\S+?)(?: -->)?\n([\s\S]*?)^```$/gm)].map(([, path, code]) => [path, code]));

const gates = "import { env } from 'build-gates/compile-time';\n";
const vueEntry = component => `import { createApp } from 'vue';\nimport App from '${component}';\ncreateApp(App).mount('#app');\n`;
const svelteEntry = component => `import { mount } from 'svelte';\nimport App from '${component}';\nmount(App, { target: document.body });\n`;
const files = {
  'build-gates.config.js': "export default { environments: ['qa', 'prod'] };\n",
  'vite.config.js': "import vue from '@vitejs/plugin-vue';\nimport { svelte } from '@sveltejs/vite-plugin-svelte';\nimport { buildGates } from 'build-gates/vite';\n" +
    'export default { plugins: [process.env.NO_PLUGIN || process.env.LAST ? [] : buildGates(), vue(), svelte(), process.env.LAST ? buildGates() : []], build: process.env.ENTRY ? { rollupOptions: { input: process.env.ENTRY } } : {} };\n',
  'src/NewPanel.vue': '<template><p>NEW_PANEL</p></template>\n',
  'src/OldPanel.vue': '<template><p>OLD_PANEL</p></template>\n',
  ...shown,
  'src/NewPanel.svelte': '<p>NEW_PANEL</p>\n',
  'src/OldPanel.svelte': '<p>OLD_PANEL</p>\n',
  'src/flag.js': `${gates}export const isQa = env('qa');\n`,
  'src/Flag.vue': "<script setup>\nimport { isQa } from './flag.js';\nimport NewPanel from './NewPanel.vue';\nimport OldPanel from './OldPanel.vue';\n</script>\n" +
    '<template><NewPanel v-if="isQa" /><OldPanel v-else /></template>\n',
  'src/flag-entry.js': vueEntry('./Flag.vue'),
  'svelte/New.svelte': '<p>NEW_PANEL</p>\n',
  'svelte/Old.svelte': '<p>OLD_PANEL</p>\n',
  'svelte/Flag.svelte': "<script>\nimport { isQa } from '../src/flag.js';\nimport New from './New.svelte';\nimport Old from './Old.svelte';\n</script>\n{#if isQa}<New />{:else}<Old />{/if}\n",
  'svelte/flag-entry.js': svelteEntry('./Flag.svelte'),
};

const either = "env('qa') ? 'NEW_PANEL' : 'OLD_PANEL'";
const panels = extension => `import NewPanel from './NewPanel.${extension}';\nimport OldPanel from './OldPanel.${extension}';\n`;
const vueFile = (script, template, attributes = ' setup') => `<script${attributes}>\n${gates}${script}</script>\n<template>${template}</template>\n`;
const svelteFile = (script, markup) => `<script>\n${gates}${script}</script>\n${markup}\n`;
/** Components that ship one side, by file name. */
const inside = {
  'Script.vue': vueFile(`const text: string = ${either};\n`, '{{ text }}', ' setup lang="ts"'),
  'Markup.vue': vueFile('', "<div><p v-if=\"env('qa')\">NEW_PANEL</p><p v-if=\"env('prod')\">OLD_PANEL</p></div>"),
  'Local.vue': vueFile(`${panels('vue')}const isQa = env('qa');\n`, '<NewPanel v-if="isQa" /><OldPanel v-else />'),
  'Values.vue': vueFile('', `<p :title="${either}" @click="log(${either})">{{ ${either} }}</p>`),
  'Style.vue': `${vueFile('', '<p>x</p>')}<style>p { content: v-bind("${either}"); }</style>\n`,
  'Options.vue': vueFile(`${panels('vue')}export default { components: { Panel: env('qa') ? NewPanel : OldPanel } };\n`, `<Panel :title="${either}" />`, ''),
  'Script.svelte': svelteFile(`const text = ${either};\n`, '<p>{text}</p>'),
  'Markup.svelte': svelteFile('', "{#if env('qa')}<p>NEW_PANEL</p>{:else}<p>OLD_PANEL</p>{/if}"),
  'Local.svelte': svelteFile(`${panels('svelte')}const isQa = env('qa');\n`, '{#if isQa}<NewPanel />{:else}<OldPanel />{/if}'),
  'Values.svelte': svelteFile('', `<button title={${either}} onclick={() => console.log(${either})}>{${either}}</button>`),
};
/** Vue shows the right side of these and ships both. */
const both = { 'Show.vue': vueFile('', "<p v-show=\"env('qa')\">NEW_PANEL</p><p v-show=\"env('prod')\">OLD_PANEL</p>") };
const mounts = {};
for (const name of ['App.vue', 'App.svelte', ...Object.keys(inside), ...Object.keys(both)]) {
  mounts[name] = `src/${name}.js`;
  files[mounts[name]] = (name.endsWith('.vue') ? vueEntry : svelteEntry)(`./${name}`);
}
for (const [name, text] of Object.entries({ ...inside, ...both })) files[`src/${name}`] = text;
files['src/app.test.js'] = `import { expect, test } from 'vitest';
import { createSSRApp } from 'vue';
import { renderToString } from 'vue/server-renderer';
import { render } from 'svelte/server';
import Vue from './App.vue';
import Svelte from './App.svelte';
test('each renders its side', async () => {
  const panel = process.env.BUILD_GATES_TARGET === 'qa' ? 'NEW_PANEL' : 'OLD_PANEL';
  expect(await renderToString(createSSRApp(Vue))).toContain(panel);
  expect(render(Svelte).body).toContain(panel);
});
`;
files['builds.mjs'] = `import { build } from 'vite';
const results = {};
for (const name of process.argv.slice(2)) {
  results[name] = {};
  for (const ssr of [false, true]) {
    let result;
    try {
      const { output } = await build({ logLevel: 'silent', build: { write: false, ssr, rollupOptions: { input: 'src/' + name + '.js' } } });
      const code = output.map(file => file.code ?? '').join('');
      result = ['NEW_PANEL', 'OLD_PANEL'].filter(text => code.includes(text));
    } catch (error) {
      result = error.message;
    }
    results[name][ssr ? 'server' : 'browser'] = result;
  }
}
console.log(JSON.stringify(results));
`;
// An edit to each component, and a config without the environment, in one dev server.
files['dev.mjs'] = `import { readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'vite';
const server = await createServer({ logLevel: 'silent', server: { middlewareMode: true, ws: false }, optimizeDeps: { noDiscovery: true } });
const read = async file => (await server.transformRequest('/src/' + file).catch(error => ({ code: error.message }))).code.split('//# source')[0];
async function until(step, file, pattern) {
  for (let end = Date.now() + 15_000; ;) {
    const code = await read(file);
    if (pattern.test(code)) return;
    if (Date.now() > end) throw new Error(step + ': ' + file + ' was served as ' + code);
    await new Promise(done => { setTimeout(done, 50); });
  }
}
const side = value => new RegExp('(?:\\\\(|= |return )' + value + '\\\\b');
for (const file of ['App.vue', 'App.svelte']) {
  await until('first', file, side(true));
  writeFileSync('src/' + file, readFileSync('src/' + file, 'utf8').replace("env('qa')", "env('prod')"));
  await until('edited', file, side(false));
}
writeFileSync('build-gates.config.js', "export default { environments: ['qa'] };");
for (const file of ['App.vue', 'App.svelte']) await until('config', file, /BG102.*"prod".*App\\.(?:vue|svelte):\\d+:\\d+/s);
await server.close();
process.exit();
`;

/** Which panels the build of an entry holds. */
async function build(entry, target, { fails, env = {} } = {}) {
  await rm(join(root, 'dist'), { recursive: true, force: true });
  run([join(root, 'node_modules/vite/bin/vite.js'), 'build'], { env: { ENTRY: entry, BUILD_GATES_TARGET: target, ...env }, fails });
  if (fails) return undefined;
  const names = (await readdir(join(root, 'dist'), { recursive: true })).filter(name => name.endsWith('.js'));
  const code = (await Promise.all(names.map(name => readFile(join(root, 'dist', name), 'utf8')))).join('\n');
  return ['NEW_PANEL', 'OLD_PANEL'].filter(text => code.includes(text));
}

try {
  if (hostSetName === 'newest') {
    assert.deepEqual(Object.keys(shown), ['src/App.vue', 'src/App.svelte']);
    await prepareConsumer({ root, run, example: 'vite', files: [], packages: [spec('vite'), spec('vitest')],
      pinned: Object.entries(versions).map(([name, version]) => `${name}@${version}`) });
    for (const [path, text] of Object.entries(files)) {
      await mkdir(dirname(join(root, path)), { recursive: true });
      await writeFile(join(root, path), text);
    }
    for (const [target, panel] of [['qa', 'NEW_PANEL'], ['prod', 'OLD_PANEL']]) {
      for (const entry of [mounts['App.vue'], mounts['App.svelte']]) assert.deepEqual(await build(entry, target), [panel]);
      // The other forms, each on its own, in one process: starting Vite takes longer than a build.
      const { stdout } = run(['builds.mjs', ...Object.keys(inside)], { env: { BUILD_GATES_TARGET: target } });
      assert.deepEqual(JSON.parse(stdout), Object.fromEntries(Object.keys(inside).map(name => [name, { browser: [panel], server: [panel] }])));
      assert.deepEqual(await build(mounts['App.vue'], target, { env: { LAST: '1' } }), [panel]);
      assert.deepEqual(await build(mounts['App.svelte'], target, { env: { LAST: '1' } }), [panel]);
      assert.deepEqual(await build('svelte/flag-entry.js', target), [panel]);
      // If these change, the guide can stop warning about them.
      assert.deepEqual(await build(mounts['Show.vue'], target), ['NEW_PANEL', 'OLD_PANEL']);
      assert.deepEqual(await build('src/flag-entry.js', target), ['NEW_PANEL', 'OLD_PANEL']);
    }
    for (const entry of ['src/flag-entry.js', 'svelte/flag-entry.js', mounts['App.vue'], mounts['App.svelte']]) {
      await build(entry, 'qa', { env: { NO_PLUGIN: '1' }, fails: resolutionError });
    }
    const { stdout } = run(['builds.mjs', ...Object.keys(inside)], { env: { BUILD_GATES_TARGET: 'qa', NO_PLUGIN: '1' } });
    for (const [name, result] of Object.entries(JSON.parse(stdout))) {
      for (const side of ['browser', 'server']) assert.match(String(result[side]), resolutionError, `${name}, ${side}`);
    }
    for (const target of ['qa', 'prod']) {
      run([join(root, 'node_modules/vitest/vitest.mjs'), 'run'], { env: { BUILD_GATES_TARGET: target } });
    }
    run([join(root, 'node_modules/vitest/vitest.mjs'), 'run'], { env: { BUILD_GATES_TARGET: 'qa', NO_PLUGIN: '1' }, fails: resolutionError });
    // The examples, as they are.
    for (const [name, extension] of [['vue', 'vue'], ['svelte', 'svelte']]) {
      const cwd = join(root, `example-${name}`);
      await cp(join(repo, 'examples', name), cwd, { recursive: true, filter: path => !/[\\/](?:node_modules|dist)$/.test(path) });
      assert.equal(await readFile(join(cwd, `src/App.${extension}`), 'utf8'), shown[`src/App.${extension}`], `examples/${name} shows other code than the guide`);
      for (const [target, panel, other] of [['qa', 'new', 'old'], ['prod', 'old', 'new']]) {
        runIn(cwd, { ...cleanEnv(), NO_COLOR: '1' })([join(root, 'node_modules/vite/bin/vite.js'), 'build'], { env: { BUILD_GATES_TARGET: target } });
        const assets = await readdir(join(cwd, 'dist/assets'));
        const code = (await Promise.all(assets.map(asset => readFile(join(cwd, 'dist/assets', asset), 'utf8')))).join('');
        assert.ok(code.includes(`The ${panel} panel`) && !code.includes(`The ${other} panel`), `examples/${name}, ${target}`);
      }
    }
    // Last: it changes the files.
    run(['dev.mjs'], { env: { BUILD_GATES_TARGET: 'qa' } });
    console.log(`components: Vue ${versions.vue} and Svelte ${versions.svelte}: env() in scripts, templates and styles shipped one side, in browser and ` +
      'server builds and whatever the plugin order; the dev server and Vitest followed; v-show, and an imported boolean in a Vue template, shipped both; without the plugin every build and Vitest failed');
  } else {
    console.log(`components: skipped with the ${hostSetName} hosts; it runs with the newest`);
  }
} finally {
  await removeRoot(root);
}
