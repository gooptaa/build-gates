import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, test } from 'node:test';

import { componentReferencesCompileTime, unsupportedFileReason } from '../src/components.js';
import { isSupportedNode, supportedNode, unsupportedNodeHint } from '../src/node-version.js';

const use = "import { env } from 'build-gates/compile-time';\nconst on = env('E3');";
const uses = (file, source) => componentReferencesCompileTime(source, file);

describe('component files', () => {
  test('finds the compile-time import in each kind of file', () => {
    assert.ok(uses('A.vue', `<template><p/></template>\n<script setup lang="ts">\n${use}\nlet x: number;\n</script>`));
    assert.ok(uses('A.vue', `<script setup generic="T extends Record<string, number>">\n${use}\n</script>`));
    assert.ok(uses('A.vue', `<script>\nexport default {};\n</script>\n<script setup>\n${use}\n</script>`));
    assert.ok(uses('A.svelte', `<script>\n${use}\n</script>\n<p>{on}</p>`));
    assert.ok(uses('A.astro', `---\n${use}\n---\n<p>{on}</p>`));
    assert.ok(uses('A.astro', `---\r\n${use.replaceAll('\n', '\r\n')}\r\n---\r\n<p/>`));
    assert.ok(uses('A.astro', `<p/>\n<script>\n${use}\n</script>`));
    assert.ok(uses('A.mdx', `# Title\n\n${use.split('\n')[0]}\n\n{env('E3') && <p/>}`));
  });

  test('finds a script after other markup', () => {
    const script = `<script setup>\n${use}\n</script\t\n>`;
    for (const before of ['<Title />', '<Title>a</Title>', '<textarea />', '<textarea><script></textarea>', '<!-- <script> -->', '<p title="<script>">a < b</p>', '<style>a { }</style>']) {
      assert.ok(uses('A.vue', `<template>${before}</template>\n${script}`), before);
    }
    assert.ok(uses('A.mdx', `\`\`\`\`md\n\`\`\`js\nx\n\`\`\`\n\`\`\`\`\n\n${use.split('\n')[0]}`));
  });

  test('reads a large file with repeated openers in linear time', () => {
    const started = performance.now();
    for (const [file, text] of [['A.vue', '<!--'], ['A.vue', '<script '], ['A.vue', '<script>'], ['A.mdx', '\n```'], ['A.astro', '\n---']]) {
      uses(file, text.repeat(200_000));
    }
    assert.ok(performance.now() - started < 5000);
  });

  test('ignores a mention that is not an import', () => {
    assert.ok(!uses('A.vue', '<script setup>\n// See build-gates/compile-time.\n</script>\n<p>build-gates/compile-time</p>'));
    assert.ok(!uses('A.vue', `<!-- <script>\n${use}\n</script> -->\n<script setup>\nlet x;\n</script>`));
    assert.ok(!uses('A.svelte', `<pre>${use}</pre>`));
    assert.ok(!uses('A.mdx', `# Docs\n\n\`\`\`js\n${use}\n\`\`\`\n\nText.`));
    assert.ok(!uses('A.astro', '---\nconst a = 1;\n---\n<p/>'));
    // The host erases an import that only types use.
    for (const statement of ["import type { env } from 'build-gates/compile-time';", "import { type env } from 'build-gates/compile-time';", "export type { env } from 'build-gates/compile-time';"]) {
      assert.ok(!uses('A.vue', `<script setup lang="ts">\n${statement}\ntype Gate = typeof env;\n</script>`), statement);
      assert.ok(uses('A.vue', `<script setup lang="ts">\n${statement}\n${use}\n</script>`), statement);
    }
  });

  test('explains only an extension the compiler does not support', () => {
    assert.match(unsupportedFileReason('/a/B.astro?x'), /does not compile \.astro files/);
    assert.match(unsupportedFileReason('/a/B.vue?vue&type=script'), /compiles \.vue files only in Vite/);
    assert.equal(unsupportedFileReason('/a/b.ts'), undefined);
    assert.equal(unsupportedFileReason('\0virtual'), undefined);
    assert.equal(unsupportedFileReason(undefined), undefined);
  });
});

describe('the supported Node versions', () => {
  test('match engines in every package', () => {
    for (const path of ['../package.json', '../../build-gates/package.json', '../../../package.json']) {
      assert.equal(JSON.parse(readFileSync(new URL(path, import.meta.url), 'utf8')).engines.node, supportedNode, path);
    }
  });

  test('are recognized', () => {
    for (const version of ['22.18.0', 'v22.23.5', '24.11.0', '26.13.0', '26.15.1']) assert.ok(isSupportedNode(version), version);
    for (const version of ['20.12.1', '22.17.9', '23.5.0', '24.10.9', '25.0.0', '26.12.0']) assert.ok(!isSupportedNode(version), version);
    assert.equal(unsupportedNodeHint('24.11.0'), undefined);
    assert.match(unsupportedNodeHint('20.12.1'), /This is Node 20\.12\.1, .*Use Node \^22\.18\.0/);
  });
});
