# Vue, Svelte, Astro and MDX files

With Vite and Vitest, use `env()` in a `.vue` or `.svelte` file as in any other module,
**in the script and in the template**. The plugin needs no option:

```vue
<!-- src/App.vue -->
<script setup>
import { env } from 'build-gates/compile-time';
import NewPanel from './NewPanel.vue';
import OldPanel from './OldPanel.vue';
</script>

<template>
  <NewPanel v-if="env('qa')" />
  <OldPanel v-else />
</template>
```

```svelte
<!-- src/App.svelte -->
<script>
import { env } from 'build-gates/compile-time';
import NewPanel from './NewPanel.svelte';
import OldPanel from './OldPanel.svelte';
</script>

{#if env('qa')}
  <NewPanel />
{:else}
  <OldPanel />
{/if}
```

A `qa` build ships only `NewPanel`. Both are complete projects:
[examples/vue](../../examples/vue/README.md) and
[examples/svelte](../../examples/svelte/README.md). The same goes for markup in the template, for
`{{ env('qa') ? 'a' : 'b' }}`, and for a boolean that the component's own script declares.

**Two forms in Vue show the right thing but ship both sides:**

- **`v-show`.** Vue keeps the element and hides it. Use `v-if`.
- **A boolean imported from another module,** such as `export const isQa = env('qa')`, in
  a template. Vue reads it when the page runs. Call `env()` in the component, or choose
  the component in the other module: `export const Panel = env('qa') ? NewPanel : OldPanel`.

Some limits:

- Text that looks like a call, such as `<p>env('qa')</p>`, is an error in a component that
  imports `env`. Show it from a string: `{{ "env('qa')" }}`.
- The component must import `env` itself, once, in a `<script>` block, not in a file that
  `src` names.
- Templates in another language, such as Pug, can't use `env()`. The script can.
- A template can't declare a name that the script imports it as, as in
  `v-for="env in list"`. The build fails and shows where.
- A Svelte **library** build isn't minified, so it can keep the other side's text. The app
  that bundles the library removes it.
- The ESLint plugin doesn't check these files. `build-gates validate` does.

**With other bundlers, and in `.astro` and `.mdx` files,** a build with `env()` in a
component fails. Put the gated code in a `.js` or `.ts` module that the component imports.
`validate` and `doctor` report `.astro` and `.mdx` files, but can't tell which bundler
compiles a `.vue` or `.svelte` file.
