import { extname } from 'node:path';

import { referencesCompileTime, supportedExtensions } from './compile.js';
import { isCompiledComponent } from './component-view.js';
import { inlineScripts } from './html.js';

/**
 * Component files, which hold modules. The Vite plugin compiles Vue's and
 * Svelte's (ADR 0017). Elsewhere a build that uses the compile-time API in one
 * fails, and validate and doctor report the kinds that nothing compiles (issue #142).
 */
export const componentExtensions = Object.freeze(['.vue', '.svelte', '.astro', '.mdx']);

/** The blocks of an MDX document that start with import or export, outside code fences. */
function mdxModules(source) {
  const blocks = [];
  let fence;
  let block;
  for (const line of source.split(/\r?\n/)) {
    const text = line.trim();
    const marker = /^(?:`{3,}|~{3,})/.exec(text)?.[0];
    if (fence) {
      if (marker?.startsWith(fence) && marker === text) fence = undefined;
    } else if (marker) {
      fence = marker;
      block = undefined;
    } else if (text === '') {
      block = undefined;
    } else if (block) {
      block.push(line);
    } else if (/^(?:import|export)\b/.test(line)) {
      block = [line];
      blocks.push(block);
    }
  }
  return blocks.map(lines => lines.join('\n'));
}

/** The JavaScript or TypeScript a component file holds, leaving out its markup and prose. */
function scriptsOf(source, extension) {
  if (extension === '.mdx') return mdxModules(source);
  // Astro's frontmatter: the lines between the first two that are `---`.
  if (extension === '.astro' && /^\s*---\s*?\n/.test(source)) {
    const start = source.indexOf('---') + 3;
    const end = source.indexOf('\n---', start);
    if (end >= 0) return [source.slice(start, end), ...inlineScripts(source.slice(end + 4), { components: true })];
  }
  return inlineScripts(source, { components: true });
}

/** Whether a component file imports the compile-time module at run time, which fails its build. */
export function componentReferencesCompileTime(source, filename) {
  if (isCompiledComponent(filename)) return referencesCompileTime(source, filename, { runtimeOnly: true });
  return scriptsOf(source, extname(filename).toLowerCase()).some(
    script => referencesCompileTime(script, 'component.ts', { runtimeOnly: true }));
}

/** Why a file's compile-time import cannot be compiled, when its extension is the reason, else undefined. */
export function unsupportedFileReason(filename) {
  const extension = extname((filename ?? '').split('?', 1)[0]).toLowerCase();
  if (extension === '' || supportedExtensions.includes(extension)) return undefined;
  if (isCompiledComponent(filename?.split('?', 1)[0])) {
    return `Build Gates compiles ${extension} files only in Vite, from the file as it is written. Elsewhere, `
      + 'move the code that uses env() to a .js or .ts module, and import that.';
  }
  return `Build Gates does not compile ${extension} files. Move the code that uses env() to a `
    + '.js or .ts module, and import that.';
}
