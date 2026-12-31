// Vue and Svelte components with Vite (issue #151). Build Gates doesn't compile
// code inside one, so a build with env() there has to fail, and the setup guide
// shows how to gate a component from a module. This builds the guide's code,
// and the form it warns about, which ships both components.
import assert from 'node:assert/strict';
import { mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { hostSetName, spec } from '../hosts.mjs';
import { cleanEnv, createRoot, prepareConsumer, removeRoot, resolutionError, runIn } from '../support.mjs';

const root = await createRoot('components');
const run = runIn(root, { ...cleanEnv(), NO_COLOR: '1' });
const { devDependencies: versions } = JSON.parse(await readFile(new URL('package.json', import.meta.url), 'utf8'));
const guide = await readFile(fileURLToPath(new URL('../../../docs/guide/setup.md', import.meta.url)), 'utf8');
const section = guide.slice(guide.indexOf('## Vue, Svelte'), guide.indexOf('## TypeScript'));
/** The page's code, each block by the path in its first line. */
const shown = Object.fromEntries([...section.matchAll(/^```\w+\n(?:\/\/|<!--) (\S+?)(?: -->)?\n([\s\S]*?)^```$/gm)].map(([, path, code]) => [path, code]));

const gates = "import { env } from 'build-gates/compile-time';\n";
const vueEntry = component => `import { createApp } from 'vue';\nimport App from '${component}';\ncreateApp(App).mount('#app');\n`;
const svelteEntry = component => `import { mount } from 'svelte';\nimport App from '${component}';\nmount(App, { target: document.body });\n`;
const files = {
  'build-gates.config.js': "export default { environments: ['qa', 'prod'] };\n",
  'vite.config.js': "import vue from '@vitejs/plugin-vue';\nimport { svelte } from '@sveltejs/vite-plugin-svelte';\nimport { buildGates } from 'build-gates/vite';\n" +
    'export default { plugins: [process.env.NO_PLUGIN ? [] : buildGates(), vue(), svelte()], build: { rollupOptions: { input: process.env.ENTRY } } };\n',
  'src/NewPanel.vue': '<template><p>NEW_PANEL</p></template>\n',
  'src/OldPanel.vue': '<template><p>OLD_PANEL</p></template>\n',
  ...shown,
  'src/guide.js': vueEntry('./App.vue'),
  'src/flag.js': `${gates}export const isQa = env('qa');\n`,
  'src/Flag.vue': "<script setup>\nimport { isQa } from './flag.js';\nimport NewPanel from './NewPanel.vue';\nimport OldPanel from './OldPanel.vue';\n</script>\n" +
    '<template><NewPanel v-if="isQa" /><OldPanel v-else /></template>\n',
  'src/flag-entry.js': vueEntry('./Flag.vue'),
  'src/Inside.vue': `<script setup>\n${gates}const text = env('qa') ? 'NEW_PANEL' : 'OLD_PANEL';\n</script>\n<template>{{ text }}</template>\n`,
  'src/inside-entry.js': vueEntry('./Inside.vue'),
  'svelte/New.svelte': '<p>NEW_PANEL</p>\n',
  'svelte/Old.svelte': '<p>OLD_PANEL</p>\n',
  'svelte/Flag.svelte': "<script>\nimport { isQa } from '../src/flag.js';\nimport New from './New.svelte';\nimport Old from './Old.svelte';\n</script>\n{#if isQa}<New />{:else}<Old />{/if}\n",
  'svelte/flag-entry.js': svelteEntry('./Flag.svelte'),
  'svelte/Inside.svelte': `<script>\n${gates}const text = env('qa') ? 'NEW_PANEL' : 'OLD_PANEL';\n</script>\n<p>{text}</p>\n`,
  'svelte/inside-entry.js': svelteEntry('./Inside.svelte'),
};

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
    assert.deepEqual(Object.keys(shown), ['src/panel.js', 'src/App.vue']);
    await prepareConsumer({ root, run, example: 'vite', files: [], packages: [spec('vite')],
      pinned: Object.entries(versions).map(([name, version]) => `${name}@${version}`) });
    for (const [path, text] of Object.entries(files)) {
      await mkdir(dirname(join(root, path)), { recursive: true });
      await writeFile(join(root, path), text);
    }
    for (const [target, panel] of [['qa', 'NEW_PANEL'], ['prod', 'OLD_PANEL']]) {
      assert.deepEqual(await build('src/guide.js', target), [panel]);
      assert.deepEqual(await build('svelte/flag-entry.js', target), [panel]);
      // If this changes, the guide can stop warning about it.
      assert.deepEqual(await build('src/flag-entry.js', target), ['NEW_PANEL', 'OLD_PANEL']);
    }
    for (const entry of ['src/guide.js', 'src/flag-entry.js', 'svelte/flag-entry.js']) {
      await build(entry, 'qa', { env: { NO_PLUGIN: '1' }, fails: resolutionError });
    }
    await build('src/inside-entry.js', 'qa', { fails: /BG301/ });
    await build('svelte/inside-entry.js', 'qa', { fails: /BG301/ });
    console.log(`components: with Vue ${versions.vue}, a component chosen in a module shipped alone, and one chosen by a boolean in a template shipped with the other; ` +
      `with Svelte ${versions.svelte}, the boolean was enough; env() inside a component, and a build without the plugin, failed`);
  } else {
    console.log(`components: skipped with the ${hostSetName} hosts; it runs with the newest`);
  }
} finally {
  await removeRoot(root);
}
