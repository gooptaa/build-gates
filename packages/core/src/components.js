import { extname } from 'node:path';

import { referencesCompileTime, supportedExtensions } from './compile.js';

/**
 * Component files that hold modules Build Gates does not compile. A build
 * that uses the compile-time API in one fails; validate and doctor look for
 * them so that they report it too (issue #142).
 */
export const componentExtensions = Object.freeze(['.vue', '.svelte', '.astro', '.mdx']);

/** The JavaScript or TypeScript a component file holds, leaving out its markup and prose. */
function scriptsOf(source, extension) {
  if (extension === '.mdx') {
    // import and export statements start a line, outside code fences.
    return source.replace(/^([ \t]*)(`{3,}|~{3,})[^]*?^[ \t]*\2[^\n]*$/gm, '')
      .split(/\r?\n[ \t]*\r?\n/).filter(block => /^(?:import|export)\b/.test(block.trimStart()));
  }
  const scripts = [...source.replace(/<!--[^]*?-->/g, '').matchAll(/<script\b(?:"[^"]*"|'[^']*'|[^>"'])*>([^]*?)<\/script\s*>/gi)]
    .map(match => match[1]);
  const frontmatter = extension === '.astro' && /^\s*---\r?\n([^]*?)\r?\n---/.exec(source);
  return frontmatter ? [frontmatter[1], ...scripts] : scripts;
}

/** Whether a component file imports the compile-time module, which fails its build. */
export function componentReferencesCompileTime(source, filename) {
  return scriptsOf(source, extname(filename).toLowerCase()).some(script => referencesCompileTime(script, 'component.ts'));
}

/** Why a file's compile-time import cannot be compiled, when its extension is the reason, else undefined. */
export function unsupportedFileReason(filename) {
  const extension = extname((filename ?? '').split('?', 1)[0]).toLowerCase();
  if (extension === '' || supportedExtensions.includes(extension)) return undefined;
  return `Build Gates does not compile ${extension} files. Move the code that uses env() to a `
    + '.js or .ts module, and import that.';
}
