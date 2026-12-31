import { extname } from 'node:path';

/** Component files whose modules Build Gates compiles, before the framework's own plugin does (ADR 0017). */
export const compiledComponents = Object.freeze(['.vue', '.svelte']);

export const isCompiledComponent = filename => compiledComponents.includes(extname(filename ?? '').toLowerCase());

const space = character => character === ' ' || character === '\t' || character === '\n' || character === '\r' || character === '\f';

/** Where a regular expression that starts at `at` ends, or `at` when the slash there divides. */
function regexEnd(text, at, from, end) {
  const before = text.slice(from, at).trimEnd();
  // `{/if}` closes a Svelte block, and in `{#if /a/}` the expression starts after the word.
  if (before === '' && /^\/[a-z]+\s*\}/.test(text.slice(at, at + 20))) return at;
  if (before !== '' && !/^(?:[#:@][a-z]+(?:\s+if)?|\.\.\.)$/.test(before) && !/(?:[(,=:[!&|?{};+\-*%<>~^]|\b(?:return|typeof|case|in|of|void|delete|do|else))$/.test(before)) return at;
  let set = false;
  for (let index = at + 1; index < end && text[index] !== '\n'; index += 1) {
    if (text[index] === '\\') index += 1;
    else if (text[index] === '[') set = true;
    else if (text[index] === ']') set = false;
    else if (text[index] === '/' && !set) return index;
  }
  return at;
}

/** Where a JavaScript expression that opened before `at` with a brace ends: its closing brace, or -1. */
function closingBrace(text, at, end) {
  let depth = 0;
  for (let index = at; index < end; index += 1) {
    const character = text[index];
    if (character === '"' || character === "'") {
      for (index += 1; index < end && text[index] !== character; index += 1) if (text[index] === '\\') index += 1;
    } else if (character === '`') {
      for (index += 1; index < end && text[index] !== '`'; index += 1) {
        if (text[index] === '\\') index += 1;
        else if (text[index] === '$' && text[index + 1] === '{') {
          index = closingBrace(text, index + 2, end);
          if (index < 0) return -1;
        }
      }
    } else if (text.startsWith('//', index)) {
      while (index + 1 < end && text[index + 1] !== '\n') index += 1;
    } else if (text.startsWith('/*', index)) {
      index = text.indexOf('*/', index + 2) + 1;
      if (index <= 0) return -1;
    } else if (character === '/') {
      index = regexEnd(text, index, at, end);
    } else if (character === '{') {
      depth += 1;
    } else if (character === '}') {
      if (depth === 0) return index;
      depth -= 1;
    }
  }
  return -1;
}

/**
 * Read a start tag from its name on: its attributes and where it ends.
 * `onBrace` is told of each brace outside a value, as in Svelte's `{...props}`.
 */
function readTag(text, at, end, { braces }) {
  const attributes = [];
  let index = at;
  while (index < end) {
    while (index < end && space(text[index])) index += 1;
    if (text[index] === '>') return { attributes, end: index + 1, empty: text[index - 1] === '/' };
    if (braces && text[index] === '{') {
      const close = closingBrace(text, index + 1, end);
      if (close < 0) break;
      attributes.push({ name: '', start: index, end: close + 1, value: { start: index, end: close + 1 } });
      index = close + 1;
      continue;
    }
    const start = index;
    // A first `=` or `/` is part of no name; take it, so that this moves on.
    index += 1;
    while (index < end && !space(text[index]) && !'=>/'.includes(text[index])) index += 1;
    const attribute = { name: text.slice(start, index), start, end: index };
    let next = index;
    while (next < end && space(text[next])) next += 1;
    if (text[next] === '=') {
      next += 1;
      while (next < end && space(text[next])) next += 1;
      const quote = text[next];
      if (quote === '"' || quote === "'") {
        let close = next + 1;
        while (close < end && text[close] !== quote) {
          if (braces && text[close] === '{') close = closingBrace(text, close + 1, end);
          if (close < 0) return undefined;
          close += 1;
        }
        attribute.value = { start: next + 1, end: close };
        index = close + 1;
      } else {
        let close = next;
        while (close < end && !space(text[close]) && text[close] !== '>') {
          if (braces && text[close] === '{') close = closingBrace(text, close + 1, end);
          if (close < 0) return undefined;
          close += 1;
        }
        attribute.value = { start: next, end: close };
        index = close;
      }
    }
    attributes.push(attribute);
  }
  return undefined;
}

const tagName = /[A-Za-z][^\s/>]*/y;
function nameAt(text, at) {
  tagName.lastIndex = at;
  return tagName.exec(text)?.[0];
}

/** Where a raw-text element's content ends: at its closing tag, or the end of the file. */
function rawEnd(text, name, from) {
  const pattern = new RegExp(`</${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?=[\\s/>])`, 'ig');
  pattern.lastIndex = from;
  return pattern.exec(text)?.index ?? text.length;
}

const voidElements = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'source', 'track', 'wbr']);

/**
 * Where the content ends of the Vue element whose start tag, a `name` tag, ends at `from`.
 * A closing tag in a comment, an attribute or an interpolation doesn't end it. `pre`: the
 * element has v-pre, where Vue reads no interpolations.
 */
function closingTag(text, name, from, end, pre) {
  let depth = 1;
  for (let at = from; at < end;) {
    if (text.startsWith('<!--', at)) {
      const close = text.indexOf('-->', at + 4);
      if (close < 0) break;
      at = close + 3;
    } else if (!pre && text.startsWith('{{', at)) {
      const close = text.indexOf('}}', at + 2);
      at = close < 0 ? at + 2 : close + 2;
    } else if (text[at] === '<' && text[at + 1] === '/') {
      if (nameAt(text, at + 2) === name) {
        depth -= 1;
        if (depth === 0) return at;
      }
      at += 2;
    } else if (text[at] === '<' && nameAt(text, at + 1)) {
      const inner = nameAt(text, at + 1);
      const tag = readTag(text, at + 1 + inner.length, end, { braces: false });
      const open = tag && !tag.empty && !voidElements.has(inner);
      if (open && !pre && tag.attributes.some(attribute => attribute.name === 'v-pre')) {
        at = closingTag(text, inner, tag.end, end, true) + 1;
      } else {
        if (open && inner === name) depth += 1;
        at = tag?.end ?? at + 1;
      }
    } else {
      at += 1;
    }
  }
  return end;
}

const attributeOf = (text, { attributes }, name) => {
  const value = attributes.find(attribute => attribute.name === name)?.value;
  return value && text.slice(value.start, value.end);
};

/** The script of a tag, unless it holds data or its code is in another file. */
function scriptOf(text, tag, end) {
  const type = attributeOf(text, tag, 'type');
  if (type !== undefined && !/^(?:module|(?:text|application)\/(?:javascript|typescript|ecmascript|babel))$/i.test(type)) return undefined;
  if (tag.attributes.some(({ name }) => name === 'src')) return undefined;
  return { start: tag.end, end, lang: attributeOf(text, tag, 'lang') };
}

/** The top-level blocks of a Vue component. Every block but an HTML template is raw text, as in Vue's parser. */
function readVue(text) {
  const scripts = [];
  const templates = [];
  const styles = [];
  const quiet = [];
  for (let at = text.indexOf('<'); at >= 0; at = text.indexOf('<', at)) {
    if (text.startsWith('<!--', at)) {
      const close = text.indexOf('-->', at + 4);
      if (close < 0) break;
      quiet.push({ start: at, end: close });
      at = close + 3;
      continue;
    }
    const name = nameAt(text, at + 1);
    const tag = name && readTag(text, at + 1 + name.length, text.length, { braces: false });
    if (!tag) {
      at += 1;
      continue;
    }
    if (tag.empty) {
      at = tag.end;
      continue;
    }
    const lang = attributeOf(text, tag, 'lang');
    const html = name === 'template' && (lang === undefined || lang === 'html');
    const end = html ? closingTag(text, name, tag.end, text.length, false) : rawEnd(text, name, tag.end);
    if (name === 'script') {
      const script = scriptOf(text, tag, end);
      if (script) scripts.push(script);
    } else if (name === 'template') {
      templates.push({ start: tag.end, end, html });
    } else if (name === 'style') {
      styles.push({ start: tag.end, end });
    }
    at = Math.max(end, tag.end);
    if (text[at] === '<') at += 2;
  }
  return { scripts, templates, styles, quiet };
}

/** The expressions of `v-bind()` in a component's CSS. Vue reads none in a comment, `//` ones included. */
function styleExpressions(text, { start, end }, quiet) {
  const css = text.slice(start, end).replace(/\/\*[\s\S]*?\*\/|\/\/.*/g, (comment, at) => {
    quiet.push({ start: start + at, end: start + at + comment.length });
    return ' '.repeat(comment.length);
  });
  return [...css.matchAll(/v-bind\s*\(/g)].flatMap(({ index, 0: opening }) => {
    let from = index + opening.length;
    let to = from;
    let quote;
    for (let depth = 0; to < css.length; to += 1) {
      const character = css[to];
      if (quote) {
        if (character === quote) quote = undefined;
      } else if (character === '"' || character === "'") quote = character;
      else if (character === '(') depth += 1;
      else if (character === ')') {
        if (depth === 0) break;
        depth -= 1;
      }
    }
    while (from < to && space(css[from])) from += 1;
    while (to > from && space(css[to - 1])) to -= 1;
    // Vue takes one pair of quotes off.
    if (to - from > 1 && css[from] === css[to - 1] && /["']/.test(css[from])) {
      from += 1;
      to -= 1;
    }
    return { start: start + from, end: start + to };
  });
}

/** Vue's template expressions: interpolations, and the values of directives. */
function vueExpressions(text, { start, end, html }, mentions, quiet) {
  // Another template language, such as Pug: its expressions are not known.
  if (!html) return mentions(text.slice(start, end)) ? [{ start, end, opaque: true }] : [];
  const found = [];
  for (let at = start; at < end;) {
    if (text.startsWith('<!--', at)) {
      const close = text.indexOf('-->', at + 4);
      const after = close < 0 ? end : close + 3;
      quiet.push({ start: at, end: after });
      at = after;
    } else if (text.startsWith('{{', at)) {
      const close = text.indexOf('}}', at + 2);
      if (close < 0 || close > end) {
        found.push({ start: at + 2, end, opaque: true });
        break;
      }
      found.push({ start: at + 2, end: close });
      at = close + 2;
    } else if (text[at] === '<' && nameAt(text, at + 1)) {
      const name = nameAt(text, at + 1);
      const tag = readTag(text, at + 1 + name.length, end, { braces: false });
      if (!tag) {
        found.push({ start: at + 1, end, opaque: true });
        break;
      }
      // Vue shows an element with v-pre, and all it contains, as it is written.
      if (tag.attributes.some(attribute => attribute.name === 'v-pre')) {
        const after = tag.empty || voidElements.has(name) ? tag.end : Math.min(closingTag(text, name, tag.end, end, true) + 1, end);
        quiet.push({ start: at, end: after });
        at = after;
        continue;
      }
      // `<env />` is the component that the setup script calls `env`, and `<gate-check />` the one it calls `GateCheck`.
      const camel = name.replace(/-(\w)/g, (_, letter) => letter.toUpperCase());
      if ([camel, camel[0].toUpperCase() + camel.slice(1)].some(mentions)) found.push({ start: at + 1, end: at + 1 + name.length, component: true });
      for (const { name: attribute, value, start: from, end: to } of tag.attributes) {
        if (!/^(?:v-|[:@#.])/.test(attribute)) continue;
        // `v-gate` is the directive that the setup script calls `vGate`.
        const directive = /^v-[\w-]+/.exec(attribute)?.[0].replace(/-(\w)/g, (_, letter) => letter.toUpperCase());
        if (directive && mentions(directive)) found.push({ start: from, end: to, component: true });
        // `:[expression]`, up to the last bracket.
        const dynamic = attribute.indexOf('[');
        if (dynamic >= 0) found.push({ start: from + dynamic + 1, end: Math.max(from + attribute.lastIndexOf(']'), from + dynamic + 1) });
        if (!value) {
          // `:env` is short for `:env="env"`.
          const argument = /^(?::|v-bind:|\.)([\w$]+)/.exec(attribute);
          if (argument) found.push({ start: from + argument[0].length - argument[1].length, end: to });
          continue;
        }
        const loop = attribute === 'v-for' && /^[\s\S]*?\s(?:in|of)\s/.exec(text.slice(value.start, value.end))?.[0];
        if (loop && !mentions(loop)) found.push({ start: value.start + loop.length, end: value.end });
        else {
          found.push({ ...value, statements: /^(?:@|v-on:)/.test(attribute),
            declares: Boolean(loop) || /^(?:#|v-slot)/.test(attribute) });
        }
      }
      at = tag.end;
    } else {
      at += 1;
    }
  }
  return found;
}

const named = { quot: '"', apos: "'", amp: '&', lt: '<', gt: '>' };

const entities = () => /(?:&(?:quot|apos|amp|lt|gt|#\d{1,7}|#x[\da-f]{1,6});)+/gi;

const decodeEntities = text => text.replace(/&(?:#x([\da-f]+)|#(\d+)|(quot|apos|amp|lt|gt));/gi, (entity, hex, decimal, name) => {
  const point = hex ? parseInt(hex, 16) : Number(decimal);
  return name ? named[name.toLowerCase()] : point <= 0xffff ? String.fromCharCode(point) : entity;
});

/**
 * An expression as Vue reads it, with its HTML entities decoded, in the same number of
 * characters. The spaces go where they split neither an operator nor a string.
 */
function decoded(value) {
  let quote;
  return value.replace(entities(), (encoded, at) => {
    const text = decodeEntities(encoded);
    const closes = quote !== undefined && text.startsWith(quote);
    if (closes) quote = undefined;
    else if (quote === undefined && /["'`]$/.test(text)) quote = text.at(-1);
    const padding = ' '.repeat(encoded.length - text.length);
    return closes || /[=<>&|!?*+-]/.test(value[at - 1] ?? '') ? text + padding : padding + text;
  });
}

// `{#if x}`, `{:else if x}`, `{@html x}`, `{...x}`: what comes before the expression.
const svelteSigil = /^\s*(?:(?:#[a-z]+|:else\s+if|:[a-z]+|@[a-z]+)(?![\w$])|\.\.\.|(?:const|let)\s)/;
const svelteDeclares = /^\s*(?:#(?:each|await|snippet)|:then|:catch|const\s|let\s|@const)(?![\w$])/;

/** The scripts and template expressions of a Svelte component. */
function readSvelte(text) {
  const scripts = [];
  const expressions = [];
  const quiet = [];
  const add = (from, to) => {
    const block = text.slice(from, to);
    const sigil = svelteSigil.exec(block)?.[0] ?? '';
    // `{#await x then y}` and `{#each x as y, i (key)}`: the expression, and what it declares.
    const binding = /^\s*#await\b/.test(block) ? /\s(?:then|catch)(?:\s+(?:[\w$]+|[{[][^]*))?\s*$/.exec(block)
      : /^\s*#each\b/.test(block) ? /^[^]*\s(?=as\s)/.exec(block.replace(/\([^()]*\)\s*$/, key => ' '.repeat(key.length))) : undefined;
    if (binding) {
      const cut = from + (binding.index || binding[0].length);
      expressions.push({ start: from + sigil.length, end: cut }, { start: cut + 1, end: to, declares: true, rest: true });
      return;
    }
    expressions.push({ start: from + sigil.length, end: to, declares: svelteDeclares.test(text.slice(from, to)) });
  };
  const inside = (from, to) => {
    for (let at = from; at < to; at += 1) {
      if (text[at] !== '{') continue;
      const close = closingBrace(text, at + 1, to);
      if (close < 0) return;
      add(at + 1, close);
      at = close;
    }
  };
  /** The rest of the file, when it can't be read: a mention of the name in it is an error. */
  const giveUp = at => expressions.push({ start: at + 1, end: text.length, opaque: true });
  let head = false;
  for (let at = 0; at < text.length;) {
    if (text.startsWith('<!--', at)) {
      const close = text.indexOf('-->', at + 4);
      const after = close < 0 ? text.length : close + 3;
      quiet.push({ start: at, end: after });
      at = after;
    } else if (text.startsWith('</svelte:head', at)) {
      head = false;
      at += 2;
    } else if (text[at] === '{') {
      const close = closingBrace(text, at + 1, text.length);
      if (close < 0) {
        giveUp(at);
        break;
      }
      add(at + 1, close);
      at = close + 1;
    } else if (text[at] === '<' && nameAt(text, at + 1)) {
      const name = nameAt(text, at + 1);
      const tag = readTag(text, at + 1 + name.length, text.length, { braces: true });
      if (!tag) {
        giveUp(at);
        break;
      }
      if (name === 'svelte:head' && !tag.empty) head = true;
      // `<Gate />` and `<gate.x />` are what the script calls that; `<gate />` is an element.
      if (/^[A-Z]|\./.test(name)) expressions.push({ start: at + 1, end: at + 1 + name.length, opaque: true });
      for (const attribute of tag.attributes) {
        if (attribute.value) inside(attribute.value.start, attribute.value.end);
        const argument = /^(let|bind|class|style):([\w$]+)/.exec(attribute.name);
        // `let:env` declares it, and `class:env` is short for `class:env={env}`.
        if (argument && (argument[1] === 'let' || !attribute.value)) {
          const from = attribute.start + argument[1].length + 1;
          expressions.push({ start: from, end: from + argument[2].length, declares: true });
        }
        // `use:env` runs the function of that name.
        const action = /^(?:use|transition|in|out|animate):/.exec(attribute.name)?.[0];
        if (action) expressions.push({ start: attribute.start + action.length, end: attribute.end, opaque: true });
      }
      at = tag.end;
      if ((name === 'script' || name === 'style') && !tag.empty) {
        const end = rawEnd(text, name, tag.end);
        const script = name === 'script' && !head && scriptOf(text, tag, end);
        if (script) scripts.push(script);
        // Svelte reads no expression in CSS.
        if (name === 'style') quiet.push({ start: tag.end, end });
        at = end;
      }
    } else {
      at += 1;
    }
  }
  return { scripts, expressions, quiet };
}

/**
 * A component as one JavaScript module with every position unchanged: its
 * scripts, and the template expressions that name an import from the
 * compile-time module, each as a statement of its own. Everything else is
 * blank. So the compiler's rules, scopes and positions apply as they are, and
 * its edits fit the component's own text.
 *
 * @param {string} source
 * @param {string} filename
 * @param {(script: string, filename: string) => { imports: { start: number, end: number, own: boolean, bound: { name: string, of: string, start: number, end: number }[] }[], code: number }} readScript
 *   the static imports of a script, with the names they bind and whether they are of the
 *   compile-time module, and where its code ends: before a comment that would hide what follows it here
 * @returns {{ text: string, filename: string, end?: number, repeated: { start: number, end: number }[], missed: number[] }}
 *   `filename` says how to parse it, `end` is where the last script ends,
 *   `repeated` are imports of that module that an earlier script already has, and `missed` are calls
 *   outside of anything this reads. Removing the import would break those if the
 *   framework reads them, so the compiler rejects them.
 */
export function viewComponent(source, filename, readScript) {
  const vue = extname(filename).toLowerCase() === '.vue';
  const { scripts, templates, styles, expressions, quiet } = vue ? readVue(source) : readSvelte(source);
  const text = source.split('');
  const view = text.map(character => (/[\n\r\u2028\u2029]/.test(character) ? character : ' '));
  const show = (from, to) => { for (let index = from; index < to; index += 1) view[index] = text[index]; };
  const lang = scripts.some(script => /^[jt]sx$/.test(script.lang ?? '')) ? 'tsx' : 'ts';
  const repeated = [];
  const missed = [];
  const names = new Set();
  // What each name is bound to. The same name for something else stays, and is an error.
  const imported = new Map();
  const again = ({ name, of }) => imported.get(name) === of;
  for (const { start, end } of scripts) {
    const { imports, code } = readScript(source.slice(start, end), `component.${lang}`);
    show(start, start + code);
    if (end < view.length) view[end] = ';';
    const blank = (from, to) => { for (let index = from; index < to; index += 1) if (!/[\n\r]/.test(view[index])) view[index] = ' '; };
    for (const { bound: specifiers, own, ...at } of imports) {
      // Vue lets both scripts import the same thing.
      if (specifiers.length > 0 && specifiers.every(again)) {
        const range = { start: start + at.start, end: start + at.end };
        if (own) repeated.push(range);
        blank(range.start, range.end);
      } else {
        for (const specifier of specifiers) {
          const { start: from, end: to } = specifier;
          if (again(specifier)) blank(start + from, start + to + (/^\s*,/.exec(source.slice(start + to))?.[0].length ?? 0));
        }
      }
      for (const { name, of } of specifiers) {
        if (!imported.has(name)) imported.set(name, of);
        if (own) names.add(name);
      }
    }
  }
  if (names.size > 0) {
    const list = [...names].map(name => name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|');
    const name = new RegExp(`(?<![\\p{ID_Continue}$]|(?<!\\.\\.)\\.)(?:${list})(?![\\p{ID_Continue}$])`, 'gu');
    // `\u0065nv` is `env` too.
    const unescaped = value => value.replace(/\\u(?:\{0*([\da-f]{1,6})\}|([\da-f]{4}))/gi, (escape, braced, four) => {
      const point = parseInt(braced ?? four, 16);
      return point <= 0x10ffff ? String.fromCodePoint(point) : escape;
    });
    const mentions = value => unescaped(vue ? decodeEntities(value) : value).search(name) >= 0;
    const all = vue ? [...templates.flatMap(template => vueExpressions(source, template, mentions, quiet)),
      ...styles.flatMap(style => styleExpressions(source, style, quiet))] : expressions;
    for (const { start, end, statements, declares, opaque, rest, component } of all) {
      const value = source.slice(start, end);
      if (component) {
        missed.push(start);
        continue;
      }
      if (!mentions(value)) continue;
      // A name or a string with a letter written as an entity has no place to put the padding.
      const spelledOut = vue && (value.match(entities()) ?? []).some(encoded => /[^\s"'`&|<>=!?:;,.+\-*/%()[\]{}\\]/.test(decodeEntities(encoded)));
      if (spelledOut || (value.search(name) < 0 && (opaque || declares))) {
        missed.push(start);
        continue;
      }
      const before = start - 1;
      // A name that the template declares, or an expression in a language
      // that is not read: show the name alone, which is not a call, so the
      // compiler rejects it where it is.
      const bare = [...value.matchAll(name)].find(match => opaque || rest || (declares && !/^\s*\(/.test(value.slice(match.index + match[0].length))));
      if (bare) {
        view[start + bare.index - 1] = ';';
        show(start + bare.index, start + bare.index + bare[0].length);
        if (start + bare.index + bare[0].length < view.length) view[start + bare.index + bare[0].length] = ';';
        continue;
      }
      view[before] = statements ? '{' : /^\s*(?:\{|function\b|class\b)/.test(value) ? '+' : ';';
      show(start, end);
      if (vue && value.includes('&')) decoded(value).split('').forEach((character, index) => { view[start + index] = character; });
      if (end < view.length) view[end] = statements ? '}' : ';';
    }
    // CSS has an env() too, whose argument is never in quotes.
    const known = [...scripts, ...all, ...quiet];
    for (const { index } of source.matchAll(new RegExp(`${name.source}(?=\\s*\\(\\s*(?:['"\`]|&))`, 'gu'))) {
      if (!known.some(({ start, end }) => start <= index && index < end)) missed.push(index);
    }
  }
  return { text: view.join(''), filename: `component.${lang}`, end: scripts.at(-1)?.end, repeated, missed, scripts };
}
