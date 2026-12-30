/**
 * The bodies of an HTML document's script elements. A small tokenizer: it
 * skips comments and the text of text-only elements, such as `textarea`
 * and `style`, and reads every tag's attributes with their quotes, so
 * `<!--` or `<script` in an attribute value or such text is not markup. Names fold ASCII
 * case only, so offsets into the document stay the same.
 *
 * In a component file, with `components`, a capitalized or self-closing tag,
 * such as `<Title />`, is a component or an empty element, not HTML's `title`.
 */
export function inlineScripts(html, { components = false } = {}) {
  const lower = html.replace(/[A-Z]+/g, letters => letters.toLowerCase());
  const nameChar = /[a-z0-9-]/;
  // Elements whose content is text, not markup, up to their closing tag.
  const textOnly = new Set(['script', 'style', 'textarea', 'title', 'xmp', 'iframe', 'noembed', 'noframes']);
  const scripts = [];
  let at = 0;
  while (at < html.length) {
    const lt = lower.indexOf('<', at);
    if (lt < 0) break;
    if (lower.startsWith('<!--', lt)) {
      const end = lower.indexOf('-->', lt + 4);
      if (end < 0) break;
      at = end + 3;
      continue;
    }
    const closing = lower[lt + 1] === '/';
    let index = lt + (closing ? 2 : 1);
    if (!/[a-z]/.test(lower[index] ?? '')) {
      // Not a tag, such as `a < b` in text, or `<!doctype>`: skip the <.
      at = lt + 1;
      continue;
    }
    const nameStart = index;
    while (index < lower.length && nameChar.test(lower[index])) index += 1;
    const name = lower.slice(nameStart, index);
    // The tag ends at the first > outside a quoted attribute value.
    let quote;
    for (; index < lower.length; index += 1) {
      const char = lower[index];
      if (quote) {
        if (char === quote) quote = undefined;
      } else if (char === '"' || char === "'") {
        quote = char;
      } else if (char === '>') {
        break;
      }
    }
    if (index >= lower.length) break;
    at = index + 1;
    if (closing || !textOnly.has(name)) continue;
    if (components && (html[index - 1] === '/' || html.slice(nameStart, nameStart + name.length) !== name)) continue;
    // A script's body, or another text-only element's text, runs to its
    // closing tag: the name followed by whitespace, a slash or >.
    const end = `</${name}`;
    let close = lower.indexOf(end, at);
    while (close >= 0 && !/^[\s/>]?$/.test(lower[close + end.length] ?? '')) close = lower.indexOf(end, close + 1);
    if (close < 0) break;
    if (name === 'script') scripts.push(html.slice(at, close));
    at = close;
  }
  return scripts;
}
