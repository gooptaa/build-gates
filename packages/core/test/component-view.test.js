import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import { transform } from '../src/index.js';

const resolution = { config: { environments: ['qa', 'prod'] }, target: 'qa' };
const IMPORT = "import { env } from 'build-gates/compile-time';";
const compile = (source, filename, options) => transform(source, { filename, resolution, ...options });
const vue = (template, script = IMPORT) => `<script setup>\n${script}\n</script>\n<template>${template}</template>\n`;
const svelte = (markup, script = IMPORT) => `<script>\n${script}\n</script>\n${markup}\n`;
/** The markup after compiling, for the file kind that `wrap` makes. */
const markup = (wrap, text, script) => {
  const file = wrap === vue ? 'A.vue' : 'A.svelte';
  const { code } = compile(wrap(text, script), file);
  assert.ok(!code.includes('build-gates'), code);
  return wrap === vue ? code.slice(code.indexOf('<template>') + 10, code.lastIndexOf('</template>')) : code.slice(code.indexOf('</script>') + 10, -1);
};
const fails = (source, file, code, line, column) => assert.throws(() => compile(source, file), error => {
  assert.equal(error.code, code, error.message);
  if (line !== undefined) assert.equal(error.line, line);
  if (column !== undefined) assert.equal(error.column, column);
  return true;
});

describe('env() in Vue and Svelte components (#151)', () => {
  test('in a script, which keeps its place and gets no export', () => {
    for (const wrap of [vue, svelte]) {
      const file = wrap === vue ? 'A.vue' : 'A.svelte';
      const source = wrap('<p>it\'s {text} é𝒳</p>', `${IMPORT}\nconst text = env('qa') ? 'a' : 'b';`);
      const { code, map } = compile(source, file, { stamp: 'bg1:0123456789abcdef' });
      assert.equal(code, source.replace(IMPORT, ';').replace("env('qa')", 'true')
        .replace('</script>', '/*! build-gates bg1:0123456789abcdef */\n</script>'));
      assert.deepEqual(map.sources, [file]);
    }
  });

  test('in template expressions', () => {
    for (const [wrap, before, after] of [
      [vue, "<A v-if=\"env('qa')\" /><B v-else-if='env(\"prod\")' />", '<A v-if="true" /><B v-else-if=\'false\' />'],
      [vue, "{{ env('qa') ? 'x' : 'y' }}{{env('prod')}} env(qa)", "{{ true ? 'x' : 'y' }}{{false}} env(qa)"],
      [vue, "<A :a=\"{ b: env('qa'), c: 1 }\" @x=\"a = 1; b(env('prod'))\" @y=\"() => env('qa')\" />", '<A :a="{ b: true, c: 1 }" @x="a = 1; b(false)" @y="() => true" />'],
      [vue, "<A v-for=\"(x, i) in env('qa') ? a : b\" :key=\"x\" title=\"env\" />", '<A v-for="(x, i) in true ? a : b" :key="x" title="env" />'],
      [vue, "<template #a><A v-if=env('qa') /></template><template v-if=\"env('prod')\"/>", '<template #a><A v-if=true /></template><template v-if="false"/>'],
      [vue, "<!-- {{ env('qa') }} --><p style=\"padding: env(safe-area-inset-top)\">a < b {{ x.env }}{{ env('qa') }}</p>", "<!-- {{ env('qa') }} --><p style=\"padding: env(safe-area-inset-top)\">a < b {{ x.env }}{{ true }}</p>"],
      [svelte, "{#if env('qa')}<A />{:else if env('prod')}<B />{/if}", '{#if true}<A />{:else if false}<B />{/if}'],
      [svelte, "it's {env('qa')}{env('prod')} env <!-- {env('qa')} -->", "it's {true}{false} env <!-- {env('qa')} -->"],
      [svelte, "<A a={env('qa')} b=\"x {env('prod') ? '}' : `{${1}`}\" {...env('qa') ? c : d} style={{ e: env('qa'), f: 1 }} />", "<A a={true} b=\"x {false ? '}' : `{${1}`}\" {...true ? c : d} style={{ e: true, f: 1 }} />"],
      [svelte, "{#each env('qa') ? a : b as { id, name }, i (id)}{@html env('prod')}{@const y = env('qa')}{/each}", '{#each true ? a : b as { id, name }, i (id)}{@html false}{@const y = true}{/each}'],
      [svelte, "<button onclick={() => { if (env('qa')) go(); }}>x</button><style>p { top: env(safe-area-inset-top) }</style>", '<button onclick={() => { if (true) go(); }}>x</button><style>p { top: env(safe-area-inset-top) }</style>'],
    ]) assert.equal(markup(wrap, before), after);
  });

  test('in v-bind() in a Vue style, and not in CSS\'s own env()', () => {
    const css = value => `<script setup>${IMPORT}</script>\n<style>p { color: v-bind(${value}); top: env(safe-area-inset-top); }</style>\n`;
    for (const quote of ['"', "'"]) {
      const inner = quote === '"' ? "'" : '"';
      const value = text => `${quote}${text} ? ${inner}red${inner} : ${inner}blue${inner}${quote}`;
      assert.equal(compile(css(value(`env(${inner}qa${inner})`)), 'A.vue').code, css(value('true')).replace(IMPORT, ';'));
    }
    fails(css('env'), 'A.vue', 'BG103', 2);
  });

  test('under another name, and next to other uses of env', () => {
    const script = "import { env as gate } from 'build-gates/compile-time';";
    assert.equal(markup(vue, "{{ gate('qa') }}{{ env('qa') }}", script), "{{ true }}{{ env('qa') }}");
    assert.equal(markup(svelte, "{gate('qa')}{#each env as x}{x}{/each}", script), '{true}{#each env as x}{x}{/each}');
  });

  test('a name the template declares, or any use but a call, is rejected where it is', () => {
    for (const text of ['<A v-for="env in b" />', '<A v-for="(env, i) of b" />', '<A #default="{ env }" />', '<A v-slot:x="env" />', '{{ env }}', '<A :env />',
      '<A :a="env" />', '<A :a="[env]" />']) fails(vue(text), 'A.vue', 'BG103', 4);
    for (const text of ['{#each b as env}{/each}', '{#await b then env}{/await}', '{#snippet a(env)}{/snippet}', '<A let:env />', '{env}', '<A {env} />', '<p class:env />',
      '{@const env = 1}']) fails(svelte(text), 'A.svelte', 'BG103', 4);
    fails(vue("<p>{{ env('staging') }}</p>"), 'A.vue', 'BG102', 4, 21);
    fails(svelte('<p>{env(x)}</p>'), 'A.svelte', 'BG101', 4, 5);
    fails(vue('{{ env( }}'), 'A.vue', 'BG104');
    fails(`<script setup>${IMPORT}</script>\n<template lang="pug">\np(v-if="env('qa')")\n</template>`, 'A.vue', 'BG103');
  });

  test('what Vue shows as written stays as written', () => {
    for (const text of ["<div v-pre :a=\"env('no')\">{{ env('no') }}<div>{{ env(x) }}</div></div>", '<br v-pre>', "<p v-pre />", "<p v-pre><!-- </p> -->{{ env }}</p>"]) {
      assert.equal(markup(vue, `${text}{{ env('qa') }}`), `${text}{{ true }}`);
    }
  });

  test('a regular expression with braces or quotes, and dynamic arguments', () => {
    assert.equal(markup(svelte, "{/\\{['\"/]/.test(a)}{a / 2}{b /2}{#if env('qa')}x{/if}"), "{/\\{['\"/]/.test(a)}{a / 2}{b /2}{#if true}x{/if}");
    assert.equal(markup(vue, "<p :[env('qa')?'a':'b']=\"c\" @[d]=\"e\" />"), "<p :[true?'a':'b']=\"c\" @[d]=\"e\" />");
    fails(vue('<p :[env()]="c" />'), 'A.vue', 'BG101', 4);
    fails(vue('<p @[env]="c" />'), 'A.vue', 'BG103', 4);
  });

  test('imports are read as JavaScript, not as text', () => {
    assert.equal(markup(vue, "{{ gate('qa') }}", "import { env /* c */ as gate } from 'build-gates/compile-time';"), '{{ true }}');
    assert.equal(markup(vue, "{{ gate('qa') }}", 'import { "env" as gate } from "build-gates/compile-time";'), '{{ true }}');
    const help = `${IMPORT}\nconst help = "${IMPORT}"; // ${IMPORT}`;
    assert.equal(compile(vue('', help), 'A.vue').code, vue('', help.replace(IMPORT, ';')));
  });

  test('markup that cannot be read to its end is an error if it could use the name', () => {
    fails(svelte("{a {#if env('qa')}x{/if}"), 'A.svelte', 'BG103');
    fails(vue("{{ a <p v-if=\"env('qa')\" />"), 'A.vue', 'BG103');
  });

  test('two scripts are one module', () => {
    const both = `<script>${IMPORT} export const a = env('qa');</script>\n<script setup lang="ts">${IMPORT}\nconst b: boolean = env('prod');</script>\n`;
    for (const file of ['A.vue', 'A.svelte']) {
      assert.equal(compile(both, file).code, '<script>; export const a = true;</script>\n<script setup lang="ts">;\nconst b: boolean = false;</script>\n');
    }
    const shared = `<script module>${IMPORT}</script>\n<script>const b = env('prod');</script>\n`;
    assert.equal(compile(shared, 'A.svelte').code, '<script module>;</script>\n<script>const b = false;</script>\n');
  });

  test('what is not the component\'s own code is left alone', () => {
    const sample = `<docs>\n<script>${IMPORT} env(x)</script>\n</docs>\n<template><p/></template>`;
    assert.equal(compile(sample, 'A.vue'), null);
    assert.equal(compile(`<svelte:head><script>${IMPORT} env(x)</script></svelte:head><p>${IMPORT}</p>`, 'A.svelte'), null);
    const data = `<svelte:head><script type="application/ld+json">{"a": 1}</script></svelte:head>${svelte("{env('qa')}")}`;
    assert.ok(compile(data, 'A.svelte').code.includes('{true}'));
    assert.equal(compile(`<script src="./a.js"></script><p>${IMPORT}</p>`, 'A.vue'), null);
    assert.equal(compile('<p>x</p>', 'A.vue'), null);
  });

  test('markup that never ends does not hang', () => {
    for (const text of ['<', '<A', '<A b="', '{', '{{', "{'", '<!--', '<template>', '<A {', '{`${', '<script>', '<a =', '{/*']) {
      for (const [wrap, file] of [[vue, 'A.vue'], [svelte, 'A.svelte']]) {
        try { compile(wrap('') + text, file); } catch (error) { assert.match(error.code ?? error.stack, /^BG/); }
      }
    }
  });

  test('after a spread, a comment, and closing tags that close nothing', () => {
    for (const [wrap, before, after] of [
      [vue, "{{ [...env('qa') ? a : b] }}", '{{ [...true ? a : b] }}'],
      [svelte, "{[...env('qa') ? a : b]}", '{[...true ? a : b]}'],
      [vue, "<p title=\"</template>\">{{ '</template>' }}{{ env('qa') }}</p>", "<p title=\"</template>\">{{ '</template>' }}{{ true }}</p>"],
    ]) assert.equal(markup(wrap, before), after);
    const script = `<script setup>${IMPORT} // it's`;
    assert.equal(compile(`${script}</script><template>{{ env('qa') }}</template>`, 'A.vue').code, "<script setup>; // it's</script><template>{{ true }}</template>");
    assert.equal(compile(`<script>${IMPORT} // it's</script>{env('qa')}`, 'A.svelte').code, "<script>; // it's</script>{true}");
    const later = `<script>// it's</script><script setup>${IMPORT}\n// it's\nconst a = env('qa');</script><template>{{ env('qa') }}</template>`;
    assert.equal(compile(later, 'A.vue').code, later.replace(IMPORT, ';').replaceAll("env('qa')", 'true'));
    const both = `<script>import { ref } from 'vue';\n${IMPORT}\nexport default {};</script><script setup>import { ref } from 'vue';\n${IMPORT}\nref(env('qa'));</script>`;
    assert.equal(compile(both, 'A.vue').code, both.replaceAll(IMPORT, ';').replace("env('qa')", 'true'));
    const css = `<style>/* v-bind("env('old')") */ // v-bind("env('old')")\na { b: v-bind("env('qa')") }</style>`;
    assert.ok(compile(`${vue('')}${css}`, 'A.vue').code.endsWith(css.replace("env('qa')", 'true')));
  });

  test('used as a component or a directive, which is an error', () => {
    for (const [wrap, text] of [[svelte, '<p use:env />'], [svelte, '<p transition:env|local={{}} />'], [svelte, '<p in:env />'], [svelte, '<env.x />'], [vue, '<env />']]) {
      fails(wrap(text), wrap === vue ? 'A.vue' : 'A.svelte', 'BG103');
    }
    const renamed = "import { env as GateCheck } from 'build-gates/compile-time';";
    for (const tag of ['GateCheck', 'gate-check', 'gateCheck']) fails(vue(`<${tag} />`, renamed), 'A.vue', 'BG103');
    const directive = "import { env as vGate } from 'build-gates/compile-time';";
    for (const use of ['v-gate', 'v-gate:a.b="1"']) fails(vue(`<p ${use} />`, directive), 'A.vue', 'BG103');
    assert.equal(markup(vue, '<env-badge />'), '<env-badge />');
  });

  test('entities, blocks that declare, unquoted CSS, and imports that share a name', () => {
    for (const [wrap, before, after] of [
      [vue, '<p v-if="env(&quot;qa&quot;) &amp;&amp; a &lt;= b" :a="() =&gt; env(&#39;prod&#x27;)" />{{ env(&apos;qa&apos;) }}', '<p v-if="true &amp;&amp; a &lt;= b" :a="() =&gt; false" />{{ true }}'],
      [svelte, "{#await env('qa') ? a : b then data}{data}{/await}{#await env('prod') ? a : b catch { message }}{/await}{#await env('qa')}{/await}", '{#await true ? a : b then data}{data}{/await}{#await false ? a : b catch { message }}{/await}{#await true}{/await}'],
      [svelte, "{#each env('qa') ? a : b as [x, y = 1], i (f(x))}{/each}{#each env('qa') ? a : b}{/each}", '{#each true ? a : b as [x, y = 1], i (f(x))}{/each}{#each true ? a : b}{/each}'],
    ]) assert.equal(markup(wrap, before), after);
    for (const other of ["import { env } from './runtime.js';", "import env from './runtime.js';", 'const env = () => 1;']) {
      for (const scripts of [[IMPORT, other], [other, IMPORT]]) {
        fails(`<script module>${scripts[0]}</script><script>${scripts[1]}</script>{env('qa')}`, 'A.svelte', 'BG104');
      }
    }
    // Different exports of one module under one name.
    fails(`<script module>${IMPORT}import { a as x } from './runtime.js';</script><script>import { b as x } from './runtime.js';</script>{env('qa')}{x()}`, 'A.svelte', 'BG104');
    const css = "<style>p { color: v-bind(env('qa') ? f('(') : 'blue'); top: v-bind( 'env(\"prod\")' ) }</style>";
    assert.ok(compile(vue('') + css, 'A.vue').code.endsWith(css.replace("env('qa')", 'true').replace('env("prod")', 'false')));
    const shared = `<script>import { ref } from 'vue';</script><script setup>${IMPORT}import x, { ref, computed } from 'vue';ref(env('qa'))</script>`;
    assert.equal(compile(shared, 'A.vue').code, shared.replace(IMPORT, ';').replace("env('qa')", 'true'));
    fails(svelte("{#each a as { b = env('qa') }}{/each}"), 'A.svelte', 'BG103');
    fails(svelte('{#await a then env}{/await}'), 'A.svelte', 'BG103');
  });

  test('a name written with an escape', () => {
    assert.equal(markup(vue, "{{ \\u0065nv('qa') }}<A :a=\"e\\u{6e}v('prod')\" />"), '{{ true }}<A :a="false" />');
    assert.equal(markup(svelte, "{\\u0065nv('qa')}"), '{true}');
    for (const text of ['<p v-if="&#101;nv(\'qa\')" />', '<p v-if="env(\'q&#x61;\')" />']) fails(vue(text), 'A.vue', 'BG103');
    fails(svelte("{#await a then \\u0065nv}{/await}"), 'A.svelte', 'BG103');
  });

  test('a script that does not parse is an error', () => {
    fails(vue('<p />', `${IMPORT}\nconst = 1;`), 'A.vue', 'BG104', 3);
  });

  test('a call outside of what is read as code is an error, not a missed call', () => {
    fails(vue("\n<p>Write env('qa')</p>"), 'A.vue', 'BG103', 5, 10);
    fails(vue("<p title=\"env('qa')\" />"), 'A.vue', 'BG103');
    fails(svelte("<p>env('qa')</p>"), 'A.svelte', 'BG103');
    fails(`${vue('')}<docs>env('qa')</docs>`, 'A.vue', 'BG103');
    // CSS's own env(), and text that isn't shown as code.
    for (const text of ['<p style="top: env(x)">env()</p>', "<p v-pre>{{ env('qa') }}</p>", "<!-- env('qa') -->"]) assert.equal(markup(vue, text), text);
  });
});
