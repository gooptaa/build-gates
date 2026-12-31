import { COMPILE_TIME_SPECIFIER, parseSource, transform } from './compile.js';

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
  let others = 0;
  transform(source, { filename, resolution, sourceMap: false, onCall: ({ names: named }, call) => {
    if (!named.some(name => names.has(name))) {
      others += 1;
      return;
    }
    const kept = call.arguments.filter((_, index) => !names.has(named[index]));
    if (value || kept.length === 0) calls.set(call.start, { constant: value });
    else {
      others += 1;
      calls.set(call.start, { kept });
    }
  } });
  if (calls.size === 0) return null;

  const { ast, scripts } = parseSource(source, filename);
  // A component's template expressions are statements only in the text that was parsed.
  const inScript = node => !scripts || scripts.some(({ start, end }) => start <= node.start && node.end <= end);
  const commentsByEnd = new Map(ast.comments.map(({ start, end }) => [end, start]));
  const left = [];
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
    if (usesPlace && (/Member/.test(kept.type) || kept.name === 'eval')) return node.extra?.parenthesized ? `0, ${text}` : `(0, ${text})`;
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
    if (from === to || text.includes('`')) return text;
    return text.split('\n').map((line, index) => (index > 0 && line.startsWith(from) ? to + line.slice(from.length) : line)).join('\n');
  }

  /** A block's statements without the braces, or undefined if they have to stay. */
  function unwrapped(block, at) {
    const inner = render(block).slice(1, -1).trim();
    if (inner === '') return '';
    if (block.directives?.length > 0) return undefined;
    // `using` cleans up at the brace.
    if (block.body.some(({ kind }) => kind === 'using' || kind === 'await using')) return undefined;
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
    const next = source.slice(at).replace(/^(?:\s|\/\/.*|\/\*[^*]*\*+(?:[^/*][^*]*\*+)*\/)+/, '');
    // A brace can end a block, or an object that what follows would join.
    if (text.endsWith('}')) return /^[[(`+\-/<]/.test(next) || /^[ \t]*(?!else\b|while\b)[^\s}/]/.test(source.slice(at)) ? `${text};` : text;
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
    const text = unwrapped(taken, node.start);
    if (text === '') return null;
    if (text !== undefined && separate(node.start, text)) return text;
    return render(taken);
  }

  /** A node's text after the change. `null` for a statement that goes. */
  function replaced(node, parent) {
    if (node.type === 'CallExpression' && calls.has(node.start) && node.callee.type === 'Identifier') {
      const { constant, kept } = calls.get(node.start);
      if (constant !== undefined) return leave(node, constant);
      return `${source.slice(node.callee.start, node.callee.end)}(${kept.map(argument => source.slice(argument.start, argument.end)).join(', ')})`;
    }
    if (node.type === 'IfStatement' && constantOf(node.test) !== undefined && inScript(node)) {
      const text = renderIf(node, parent);
      if (text !== undefined) return text;
    }
    if (node.type === 'IfStatement' && node.alternate?.type === 'IfStatement' && constantOf(node.alternate.test) !== undefined && inScript(node)) {
      const { alternate } = node;
      const taken = constantOf(alternate.test) ? alternate.consequent : alternate.alternate;
      if (!taken && !hoists(alternate.consequent)) return source.slice(node.start, node.consequent.start).replace(source.slice(node.test.start, node.test.end), () => textOf(node.test, node)) + (textOf(node.consequent, node) ?? '{}');
    }
    if (node.type === 'ExpressionStatement' && inScript(node) && !node.expression.extra?.parenthesized
      && /^(?:Logical|Conditional)/.test(node.expression.type) && constantOf(node.expression) !== undefined
      && lists.test(parent.type)) return null;
    if (node.type === 'ExpressionStatement' && inScript(node) && lists.test(parent.type)) {
      // Without semicolons, a statement that now starts with a parenthesis would join the one before.
      const text = render(node);
      return !separate(node.start, text) && separate(node.start, source.slice(node.start)) ? `;${text}` : text;
    }
    if (node.type === 'JSXExpressionContainer' && /^JSX(?:Element|Fragment)$/.test(parent.type)) {
      const constant = constantOf(node.expression);
      if (constant !== undefined) return '';
      const kept = remaining(node.expression);
      if (kept !== node.expression && /^JSX/.test(kept.type)) return render(kept);
      if (kept !== node.expression && kept.type === 'NullLiteral') return '';
    }
    if (/^(?:Logical|Conditional|Unary)Expression$/.test(node.type)) {
      const constant = constantOf(node);
      if (constant !== undefined) return leave(node, constant);
      const kept = remaining(node);
      if (kept !== node) return inPlace(node, kept, parent);
    }
    return undefined;
  }

  /** A node's own text, with what changed inside it. */
  function render(node) {
    const pieces = [];
    let at = node.start;
    for (const child of childrenOf(node)) {
      const text = replaced(child, node);
      let { start, end } = child;
      if (text === null) {
        // Take the line with the statement, if it has it to itself.
        const from = lineStart(source, start);
        const rest = /^[ \t]*(?:\r?\n|$)/.exec(source.slice(end));
        if (rest && source.slice(from, start).trim() === '' && from >= at) {
          start = from;
          end += rest[0].length;
        }
        if (start === child.start && !separate(start, source.slice(end).trimStart())) {
          pieces.push(source.slice(at, start), ';');
          at = end;
          continue;
        }
      }
      pieces.push(source.slice(at, start), text === undefined ? render(child) : text ?? '');
      at = end;
    }
    pieces.push(source.slice(at, node.end));
    return pieces.join('');
  }

  const { program } = ast;
  let code = source.slice(0, program.start) + render(program) + source.slice(program.end);
  if (others === 0) code = withoutImport(code, filename);
  // Nothing is reported for a change that is not JavaScript any more.
  parseSource(code, filename);
  left.sort((a, b) => a.line - b.line || a.column - b.column);
  return { code, calls: calls.size, left };
}

/** The module without its static import of `env`, which nothing uses any more. */
function withoutImport(code, filename) {
  const { body, directives } = parseSource(code, filename).ast.program;
  const statements = [...directives, ...body];
  const imports = body.filter(node => node.type === 'ImportDeclaration' && node.source.value === COMPILE_TIME_SPECIFIER);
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
  return text;
}
