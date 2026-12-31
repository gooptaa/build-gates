import { COMPILE_TIME_SPECIFIER, moduleSyntax, parseSource, transform } from './compile.js';

const lineStart = (text, at) => text.lastIndexOf('\n', at - 1) + 1;
const indentAt = (text, at) => /^[ \t]*/.exec(text.slice(lineStart(text, at), at))[0];

/** An AST node's child nodes, in source order. */
function childrenOf(node) {
  const children = [];
  for (const key in node) {
    if (key === 'loc' || key === 'extra' || key === 'errors' || key.endsWith('omments') || key === 'tokens') continue;
    const value = node[key];
    for (const item of Array.isArray(value) ? value : [value]) if (typeof item?.type === 'string' && typeof item.start === 'number') children.push(item);
  }
  // Shorthand properties and import specifiers hold one position twice.
  return children.sort((a, b) => a.start - b.start || b.end - a.end)
    .filter((child, index, all) => index === 0 || child.start >= all[index - 1].end);
}

const lists = /^(?:Program|BlockStatement|StaticBlock|SwitchCase|TSModuleBlock)$/;

const isFunction = node => /Function|ObjectMethod|ClassMethod|ClassPrivateMethod/.test(node.type);

/** Whether removing a statement would remove a name that code outside it can see. */
function hoists(node, top = true) {
  if (!node) return false;
  if (node.type === 'VariableDeclaration' && node.kind === 'var') return true;
  if (node.type === 'FunctionDeclaration') return true;
  if (isFunction(node) && !top) return false;
  return childrenOf(node).some(child => hoists(child, false));
}

/** The names that a block's own declarations bind, or undefined if one can't be told. */
function declaredNames(statements) {
  const names = [];
  const pattern = node => {
    if (!node) return;
    if (node.type === 'Identifier') names.push(node.name);
    else if (node.type === 'AssignmentPattern') pattern(node.left);
    else if (node.type === 'RestElement') pattern(node.argument);
    else if (node.type === 'ArrayPattern') node.elements.forEach(pattern);
    else if (node.type === 'ObjectPattern') node.properties.forEach(property => pattern(property.value ?? property));
  };
  for (const statement of statements) {
    if (statement.type === 'VariableDeclaration') statement.declarations.forEach(({ id }) => pattern(id));
    else if (/Declaration$/.test(statement.type)) pattern(statement.id);
  }
  return names;
}

/**
 * Take a name out of a module's `env()` calls. `value` is what `env('name')`
 * is from now on: `false` for an environment that is gone, `true` for a gate
 * that has shipped everywhere. A call that names others too loses the name,
 * or becomes `true`. A call that becomes a constant is simplified away where
 * the result is sure to mean the same: `if`, `&&`, `||`, `!` and `? :`.
 *
 * @param {string} source
 * @param {{ filename: string, resolution: object, names: ReadonlySet<string>, value: boolean }} options
 * @returns {{ code: string, calls: number, left: { line: number, column: number, value: boolean }[] } | null}
 *   `left` are the constants that stay in the code for a person to look at;
 *   null if no call names it.
 */
export function retire(source, { filename, resolution, names, value }) {
  /** Each call by its start: a constant, or the arguments it keeps. */
  const calls = new Map();
  transform(source, { filename, resolution, sourceMap: false, onCall: ({ names: named }, call) => {
    if (!named.some(name => names.has(name))) return;
    const kept = call.arguments.filter((_, index) => !names.has(named[index]));
    if (value || kept.length === 0) calls.set(call.start, { constant: value });
    else calls.set(call.start, { kept, keptNames: named.filter(name => !names.has(name)) });
  } });
  if (calls.size === 0) return null;

  const { ast, scripts } = parseSource(source, filename);
  // A component's template expressions are statements only in the text that was parsed.
  const inScript = node => !scripts || scripts.some(({ start, end }) => start <= node.start && node.end <= end);
  const commentsByEnd = new Map(ast.comments.map(({ start, end }) => [end, start]));
  const left = [];
  // Put at both ends of each statement that changed, until `apart` has looked at it.
  let mark = '\uE000';
  while (source.includes(mark)) mark = String.fromCharCode(mark.charCodeAt(0) + 1);
  const words = new Map();
  const countWords = () => {
    if (words.size === 0) for (const [word] of source.matchAll(/[\p{ID_Start}$_][\p{ID_Continue}$]*/gu)) words.set(word, (words.get(word) ?? 0) + 1);
    return words;
  };

  /** What an expression is after the change, when that is a constant: true, false or undefined. */
  function constantOf(node) {
    if (!node) return undefined;
    if (node.type === 'CallExpression') return calls.get(node.start)?.constant !== undefined && node.callee.type === 'Identifier' ? calls.get(node.start).constant : undefined;
    if (node.type === 'UnaryExpression' && node.operator === '!') {
      const argument = constantOf(node.argument);
      return argument === undefined ? undefined : !argument;
    }
    if (node.type === 'LogicalExpression' && node.operator !== '??') {
      const first = constantOf(node.left);
      if (first === undefined) return undefined;
      return first === (node.operator === '||') ? first : constantOf(node.right);
    }
    if (node.type === 'ConditionalExpression') {
      const test = constantOf(node.test);
      return test === undefined ? undefined : constantOf(test ? node.consequent : node.alternate);
    }
    return undefined;
  }

  /** The expression that a constant leaves of `node`, or `node` itself. */
  function remaining(node) {
    if (constantOf(node) !== undefined) return node;
    if (node.type === 'LogicalExpression' && node.operator !== '??' && constantOf(node.left) !== undefined) return remaining(node.right);
    if (node.type === 'ConditionalExpression' && constantOf(node.test) !== undefined) {
      return remaining(constantOf(node.test) ? node.consequent : node.alternate);
    }
    return node;
  }

  const leave = (node, constant) => {
    left.push({ line: node.loc.start.line, column: node.loc.start.column + 1, value: constant });
    return String(constant);
  };

  /** A node's text after the change, whatever becomes of it. */
  const textOf = (node, parent) => {
    const text = replaced(node, parent);
    return text === undefined ? render(node) : text;
  };

  /** An expression with its own parentheses. */
  function withParentheses(node, parent) {
    if (!node.extra?.parenthesized) return textOf(node, parent);
    const opening = source.slice(node.extra.parenStart, node.start);
    let close = node.end;
    for (let depth = opening.replace(/\/\/[^\n]*|\/\*[\s\S]*?\*\//g, '').split('(').length - 1; depth > 0; close += 1) {
      if (source.startsWith('//', close)) close = source.indexOf('\n', close);
      else if (source.startsWith('/*', close)) close = source.indexOf('*/', close) + 1;
      else if (source[close] === ')') depth -= 1;
    }
    return opening + textOf(node, parent) + source.slice(node.end, close);
  }

  /** An expression in place of a larger one that had `parent`. */
  function inPlace(node, kept, parent) {
    const text = withParentheses(kept, parent);
    // `(on ? a.b : c)()` calls a function without `this`; `(a.b)()` would pass it `a`. And `delete` would delete.
    const usesPlace = node === parent.callee && parent.type !== 'NewExpression' || node === parent.tag || parent.operator === 'delete';
    // `typeof x` allows a name that nothing declares.
    const lenient = parent.operator === 'typeof' && kept.type === 'Identifier';
    if (lenient || (usesPlace && (/Member/.test(kept.type) || kept.name === 'eval' || (parent.operator === 'delete' && kept.type === 'Identifier')))) return node.extra?.parenthesized ? `0, ${text}` : `(0, ${text})`;
    if (kept.extra?.parenthesized || node.extra?.parenthesized) return text;
    // An object as an arrow's body or a statement's start would be a block.
    const starts = /^(?:\{|function\b|class\b|async\b|let\b)/.test(text) && (parent.type === 'ExpressionStatement' || parent.type === 'ArrowFunctionExpression'
      || parent.type === 'ExportDefaultDeclaration');
    // `a || b` in place of `true && (…)` can bind less tightly than what it replaces.
    const looser = /^(?:Logical|Binary|Assignment|Conditional|Sequence|Yield|ArrowFunction|TS|Await|Unary)/.test(kept.type)
      && /^(?:Logical|Binary|Unary|Member|Optional|Call|New|TaggedTemplate|Await|TS|Spread|Conditional|Update)/.test(parent.type);
    return starts || looser ? `(${text})` : text;
  }

  /** Text moved from one indentation to another. */
  function reindent(text, from, to) {
    // The lines of a template literal, or of a string that goes on after a backslash, are its value.
    if (from === to || /`|\\[\r\n]/.test(text)) return text;
    return text.split('\n').map((line, index) => (index > 0 && line.startsWith(from) ? to + line.slice(from.length) : line)).join('\n');
  }

  /** A block's statements without the braces, or undefined if they have to stay. `rendered` is its text. */
  function unwrapped(block, rendered, at) {
    const inner = rendered.slice(1, -1).split(mark).map((text, index, all) => (all.length === 1 ? text.trim() : index === 0 ? text.trimStart() : index === all.length - 1 ? text.trimEnd() : text)).join(mark);
    if (inner === '') return '';
    if (block.directives?.length > 0) return undefined;
    // `using` cleans up at the brace.
    if (block.body.some(({ kind }) => kind === 'using' || kind === 'await using')) return undefined;
    // An escaped name isn't among the words that are counted, and `eval` can make one.
    if (block.body.some(({ type }) => /Declaration$/.test(type)) && /\\u|\beval\b/.test(source)) return undefined;
    const count = countWords();
    const text = source.slice(block.start, block.end);
    for (const name of declaredNames(block.body)) {
      const within = [...text.matchAll(/[\p{ID_Start}$_][\p{ID_Continue}$]*/gu)].filter(([word]) => word === name).length;
      if (count.get(name) !== within) return undefined;
    }
    // Without its brace, a comment at the end would take in what follows.
    if (/\/\/[^\n]*$/.test(inner)) return undefined;
    const first = block.body[0];
    const own = first && lineStart(source, first.start) > block.start ? indentAt(source, first.start) : undefined;
    return own === undefined ? inner : reindent(inner, own, indentAt(source, at));
  }

  /** Whether text can follow what is before `at` without joining the statement there. */
  function separate(at, text) {
    let end = at;
    for (;;) {
      end = source.slice(0, end).trimEnd().length;
      const comment = commentsByEnd.get(end);
      if (comment === undefined) break;
      end = comment;
    }
    const before = end > 0 ? source[end - 1] : undefined;
    return before === undefined || ';{'.includes(before) || !/^[[(`+\-/<]/.test(text);
  }

  /** A statement's text with a semicolon where what follows `at` would join it. */
  function terminated(at, text) {
    if (text.endsWith(';')) return text;
    // A brace can end a block, or an object. `apart` looks at the next line.
    if (text.endsWith('}')) return /^[ \t]*(?!else\b|while\b)[^\s}/]/.test(source.slice(at)) ? `${text};` : text;
    return /^[ \t]*\r?\n\s*(?![[(`+\-/*<,.?%&|^=\s])|^\s*(?:\}|$)/.test(source.slice(at)) ? text : `${text};`;
  }

  /** An `if` whose test became a constant: its text, or null when nothing is left. */
  function renderIf(node, parent) {
    const text = simplerIf(node, parent);
    return text ? terminated(node.end, text) : text;
  }

  function simplerIf(node, parent) {
    const taken = constantOf(node.test) ? node.consequent : node.alternate;
    const dropped = constantOf(node.test) ? node.alternate : node.consequent;
    if (hoists(dropped)) return undefined;
    const listed = lists.test(parent.type);
    if (!taken || taken.type === 'EmptyStatement') return listed ? null : '{}';
    if (taken.type === 'IfStatement' && constantOf(taken.test) !== undefined) {
      const text = renderIf(taken, parent);
      if (text !== undefined) return text;
    }
    if (!listed) return textOf(taken, node) ?? '{}';
    if (taken.type !== 'BlockStatement') {
      const text = textOf(taken, node);
      if (text === null) return null;
      return separate(node.start, text) ? reindent(text, indentAt(source, taken.start), indentAt(source, node.start)) : `{ ${text} }`;
    }
    const rendered = render(taken);
    const text = unwrapped(taken, rendered, node.start);
    if (text === '') return null;
    return text !== undefined && separate(node.start, text) ? text : rendered;
  }

  /** A node's text after the change. `null` for a statement that goes. */
  function replaced(node, parent) {
    if (node.type === 'CallExpression' && calls.has(node.start) && node.callee.type === 'Identifier') {
      const { constant, kept, keptNames } = calls.get(node.start);
      if (constant !== undefined) return leave(node, constant);
      // Positions inside an entity in a Vue template aren't the text's, so write those names again.
      if (!inScript(node) && /&[#\w]+;/.test(source.slice(node.start, node.end))) {
        return `${source.slice(node.callee.start, node.callee.end)}(${keptNames.map(name => JSON.stringify(name).replaceAll('&', '&amp;').replaceAll('"', '&quot;')).join(', ')})`;
      }
      return `${source.slice(node.callee.start, node.callee.end)}(${kept.map(argument => source.slice(argument.start, argument.end)).join(', ')})`;
    }
    if (node.type === 'IfStatement' && constantOf(node.test) !== undefined && inScript(node)) {
      const text = renderIf(node, parent);
      if (text !== undefined) return text;
    }
    if (node.type === 'IfStatement' && node.alternate?.type === 'IfStatement' && constantOf(node.alternate.test) !== undefined && inScript(node)) {
      const { alternate } = node;
      const taken = constantOf(alternate.test) ? alternate.consequent : alternate.alternate;
      if (!taken && !hoists(alternate.consequent)) return source.slice(node.start, node.test.start) + textOf(node.test, node) + source.slice(node.test.end, node.consequent.start) + (textOf(node.consequent, node) ?? '{}');
    }
    if (node.type === 'ExpressionStatement' && inScript(node) && !node.expression.extra?.parenthesized
      && /^(?:Logical|Conditional)/.test(node.expression.type) && constantOf(node.expression) !== undefined
      && lists.test(parent.type)) return null;
    if (node.type === 'ExpressionStatement' && inScript(node) && lists.test(parent.type)) {
      // Without semicolons, a statement that now starts with a parenthesis would join the one before.
      const text = render(node);
      if (text === source.slice(node.start, node.end)) return undefined;
      return !separate(node.start, text) && separate(node.start, source.slice(node.start)) ? `;${text}` : text;
    }
    if (node.type === 'JSXExpressionContainer' && /^JSX(?:Element|Fragment)$/.test(parent.type)) {
      const constant = constantOf(node.expression);
      if (constant !== undefined) return '';
      const kept = remaining(node.expression);
      if (kept !== node.expression && /^JSX/.test(kept.type)) return render(kept);
      if (kept !== node.expression && kept.type === 'NullLiteral') return '';
    }
    // Vue decodes entities in a template, so positions there can differ from the text's.
    if (/^(?:Logical|Conditional|Unary)Expression$/.test(node.type) && (inScript(node) || !/&[#\w]+;/.test(source.slice(Math.max(0, node.start - 8), node.end + 8)))) {
      const constant = constantOf(node);
      if (constant !== undefined) return leave(node, constant);
      const kept = remaining(node);
      if (kept !== node) return inPlace(node, kept, parent);
    }
    return undefined;
  }

  /** Text in place of `source` from `start` to `end`, apart from a word on either side, as in `return!env('a')` and `env('a')in b`. */
  function spaced(text, start, end) {
    const word = /[\p{ID_Continue}$]/u;
    const before = word.test(source[start - 1] ?? '') && word.test(text[0] ?? '') ? ' ' : '';
    return `${before}${text}${word.test(source[end] ?? '') && word.test(text.at(-1) ?? '') ? ' ' : ''}`;
  }

  /** A node's own text, with what changed inside it. */
  function render(node) {
    const pieces = [];
    let at = node.start;
    for (const child of childrenOf(node)) {
      const text = replaced(child, node);
      let { start, end } = child;
      const edge = text !== undefined && lists.test(node.type) && inScript(child) ? mark : '';
      if (text === null) {
        // Take the line with the statement, if it has it to itself.
        const from = lineStart(source, start);
        const rest = /^[ \t]*(?:\r?\n|$)/.exec(source.slice(end));
        if (rest && source.slice(from, start).trim() === '' && from >= at) {
          start = from;
          end += rest[0].length;
        }
      }
      pieces.push(source.slice(at, start), edge, text === undefined ? render(child) : spaced(text ?? '', start, end), edge);
      at = end;
    }
    pieces.push(source.slice(at, node.end));
    return pieces.join('');
  }

  const { program } = ast;
  let code = apart(source.slice(0, program.start) + render(program) + source.slice(program.end), mark, filename);
  // Those left can have been in code that went.
  let calling = false;
  transform(code, { filename, resolution, sourceMap: false, onCall: () => { calling = true; } });
  if (!calling) code = withoutImport(code, filename);
  // Nothing is reported for a change that is not JavaScript any more.
  parseSource(code, filename);
  left.sort((a, b) => a.line - b.line || a.column - b.column);
  return { code, calls: calls.size, left };
}

/**
 * The code without its marks. Where one was, a statement has to start or end: without a
 * semicolon, what is left on both sides can join, as `a = {}` and `(b)` on the next line do.
 */
function apart(marked, mark, filename) {
  const marks = [];
  let code = marked.split(mark).reduce((text, piece) => {
    marks.push(text.length);
    return text + piece;
  });
  let ast;
  for (let tries = marks.length; !ast; tries -= 1) {
    try {
      ({ ast } = parseSource(code, filename));
    } catch (error) {
      // What joined isn't JavaScript, as in `a = 1` and `/b/.test(c)`: end the statement before the error.
      const lines = code.split('\n').slice(0, error.line - 1);
      const at = lines.join('\n').length + error.column;
      const index = marks.findLastIndex(position => position <= at && /[^\s;{}]\s*$/.test(code.slice(Math.max(0, position - 200), position)));
      if (tries === 0 || index < 0) throw error;
      code = `${code.slice(0, marks[index])};${code.slice(marks[index])}`;
      for (let later = index; later < marks.length; later += 1) marks[later] += 1;
    }
  }
  const inComment = position => ast.comments.find(({ start, end }) => start <= position && position < end);
  for (let index = marks.length - 1; index >= 0; index -= 1) {
    let before = marks[index];
    let after = marks[index];
    for (let comment; before > 0 && ((comment = inComment(before - 1)) || /\s/.test(code[before - 1]));) before = comment ? comment.start : before - 1;
    for (let comment; after < code.length && ((comment = inComment(after)) || /\s/.test(code[after]));) after = comment ? comment.end : after + 1;
    let around = ast.program;
    for (let next = around; next; next = childrenOf(around).find(({ start, end }) => start < after && after < end)) around = next;
    if (code[after] === ';' || lists.test(around.type) || around.type === 'SwitchStatement') continue;
    code = `${code.slice(0, before)};${code.slice(before)}`;
    ({ ast } = parseSource(code, filename));
  }
  return code;
}

/** The module without its static import of `env`, which nothing uses any more. */
function withoutImport(code, filename) {
  const { ast, scripts } = parseSource(code, filename);
  const { body, directives } = ast.program;
  const statements = [...directives, ...body];
  const imports = body.filter(node => node.type === 'ImportDeclaration' && node.source.value === COMPILE_TIME_SPECIFIER);
  // As when compiling: without any import or export, a host can take the file for a script,
  // which has no strict mode. A component's script is always a module.
  const staysModule = scripts || body.some(node => !imports.includes(node) && moduleSyntax.has(node.type)
    && node.importKind !== 'type' && node.exportKind !== 'type');
  if (!staysModule) {
    const { start, end } = imports.shift();
    return withoutImport(`${code.slice(0, start)}export {};${code.slice(end)}`, filename);
  }
  let text = code;
  for (const node of imports.reverse()) {
    const { start, end } = node;
    // The import can be what keeps the statements around it apart.
    const at = statements.indexOf(node);
    const before = statements[at - 1];
    const after = statements[at + 1];
    const joins = before && after && code[before.end - 1] !== ';' && /[[(`+\-/<]/.test(code[after.start]);
    const from = lineStart(text, start);
    const rest = /^[ \t]*(?:\r?\n|$)/.exec(text.slice(end));
    const whole = rest && text.slice(from, start).trim() === '';
    text = text.slice(0, whole ? from : start) + (joins ? ';' : '') + text.slice(whole ? end + rest[0].length : end);
  }
  // A component's second script can import it again, which its view leaves out while the first does.
  return scripts && imports.length > 0 ? withoutImport(text, filename) : text;
}
