import { extname } from 'node:path';

import { parse } from '@babel/parser';
import traverseModule from '@babel/traverse';
import MagicString from 'magic-string';

import { environmentsOf } from './config.js';
import { BuildGatesError, codes, quoteName } from './diagnostics.js';
import { isCompiledComponent, viewComponent } from './component-view.js';
import { stampComment } from './provenance.js';

const traverse = traverseModule.default ?? traverseModule;

/** The compile-only module specifier that applications import `env` from. */
export const COMPILE_TIME_SPECIFIER = 'build-gates/compile-time';

/**
 * The specifier as a string literal's source text can spell it: each
 * character as itself or as an escape that cooks to it (`\x2d`, `\u002d`,
 * `\u{2d}`, or `\-` for a character without a meaning of its own), with
 * line continuations anywhere. Escape-free text is matched with includes.
 */
const spelled = (() => {
  const continuation = String.raw`(?:\\(?:\r\n|[\n\r\u2028\u2029]))*`;
  const character = c => {
    // Every character of the specifier is two hex digits, in either case.
    const hex = [...c.codePointAt(0).toString(16)].map(d => (/[a-f]/.test(d) ? `[${d}${d.toUpperCase()}]` : d)).join('');
    const forms = [c.replace(/[.*+?^${}()|[\]\\/-]/g, '\\$&'),
      String.raw`\\x${hex}`, String.raw`\\u00${hex}`, String.raw`\\u\{0*${hex}\}`];
    // Letters with a meaning of their own after a backslash: \b, \t, \u.
    if (!/[bfnrtvux0-9]/.test(c)) forms.push(String.raw`\\${forms[0]}`);
    return `(?:${forms.join('|')})`;
  };
  return new RegExp([...COMPILE_TIME_SPECIFIER].map(character).join(continuation));
})();

/**
 * Whether the source might name the compile-time specifier: as written, or
 * with escapes a string literal cooks to it (issue #65). The adapters and
 * validate skip a module without it; true does not mean the module uses it.
 *
 * @param {string} source
 */
export function mentionsSpecifier(source) {
  return source.includes(COMPILE_TIME_SPECIFIER) || (source.includes('\\') && spelled.test(source));
}

const API = 'env';

// Syntax the hosts build that Babel parses only on request (issue #70):
// decorators, and import attributes in their older `assert` form. Babel's
// legacy and standard decorators cannot be enabled together, and each
// rejects a form the other accepts: legacy rejects `accessor` fields,
// standard rejects parameter decorators (NestJS, Angular). So a module is
// parsed with each in turn, the one a file of that kind more likely uses
// first: legacy for TypeScript, where experimentalDecorators is common, and
// standard for JavaScript.
const legacy = ['decorators-legacy'];
const standard = [['decorators', {}], 'decoratorAutoAccessors'];
const javascript = [['jsx', ...standard], ['jsx', ...legacy]];
const typescript = [['typescript', ...legacy], ['typescript', ...standard]];
const tsx = typescript.map(plugins => ['jsx', ...plugins]);
const parserPlugins = {
  '.js': javascript,
  '.jsx': javascript,
  '.mjs': javascript,
  '.cjs': javascript,
  '.ts': typescript,
  '.mts': typescript,
  '.cts': typescript,
  '.tsx': tsx,
};

/** File extensions the compiler can parse. */
export const supportedExtensions = Object.freeze(Object.keys(parserPlugins));

const identifierPart = /[\p{ID_Continue}$\u200c\u200d\\]/u;

/**
 * The literal that replaces a call, padded where a neighboring character could
 * otherwise join it into one token, as in `env('E3')in obj` or `env('E3')as T`.
 */
function replacement(source, { start, end }, value) {
  const before = start > 0 && identifierPart.test(source[start - 1]) ? ' ' : '';
  const after = end < source.length && identifierPart.test(source[end]) ? ' ' : '';
  return `${before}${value}${after}`;
}

function excerpt(source, node) {
  const text = source.slice(node.start, node.end).replace(/\s+/g, ' ');
  return text.length > 60 ? `${text.slice(0, 57)}...` : text;
}

/** `assert {` after a static import's or re-export's module specifier. */
const assertAttributes = /(\b(?:from|import)\s*(["'])[^"'\n]*\2\s*)assert(\s*\{)/g;

/**
 * The static imports in a component's script, `own` for the compile-time module's, and where its code
 * ends: before a comment at its very end. A script that doesn't parse fails later.
 */
function readScript(script, filename) {
  const all = { imports: [], code: script.length };
  try {
    const ast = parseModule(script, filename);
    const comment = ast.comments.at(-1);
    if (comment?.end === script.length) all.code = comment.start;
    all.imports = ast.program.body
      .filter(node => node.type === 'ImportDeclaration')
      .map(({ start, end, source, specifiers }) => ({ start, end, own: isSpecifierLiteral(source),
        bound: specifiers.map(({ type, local, imported, start: from, end: to }) => ({
          name: local.name, of: JSON.stringify([source.value, type, imported?.name ?? imported?.value]), start: from, end: to,
        })) }));
  } catch {
    // Reported when the whole component is parsed.
  }
  return all;
}

/** What to parse for a file: a component's view as one module, or the source itself. */
const viewOf = (source, filename) => (isCompiledComponent(filename)
  ? viewComponent(source, filename, readScript) : { text: source, filename, repeated: [], missed: [] });

/** `kind`: a file name whose extension says how to parse, when the file's own does not. */
function parseModule(source, filename, kind = filename) {
  const variants = parserPlugins[extname(kind).toLowerCase()];
  if (!variants) {
    throw new BuildGatesError(codes.PARSE_FAILED,
      `cannot parse a module with this extension; supported: ${supportedExtensions.join(', ')}.`,
      { file: filename, hint: 'Move the code that uses env() to a .js or .ts module, and import that.' });
  }
  /** Parse with each variant in turn; report the error of the one this kind of file more likely uses. */
  const attempt = text => {
    let cause;
    for (const plugins of variants) {
      try {
        return parse(text, { sourceType: 'unambiguous', sourceFilename: filename, plugins });
      } catch (error) {
        // Every variant parses nesting the same way, so do not retry.
        if (error instanceof RangeError) throw tooDeep(filename, error);
        cause ??= error;
      }
    }
    const { line, column } = cause.loc ?? {};
    throw new BuildGatesError(codes.PARSE_FAILED, `could not parse the module: ${cause.message}`, {
      file: filename, line, column: column === undefined ? undefined : column + 1, cause,
    });
  };

  // Babel 8 parses import attributes only in their `with` form; the hosts
  // still build `assert`. Parse a copy with `assert` written as `with` and
  // padded to the same length, so every position matches the original. The
  // pattern can also match text inside a string, so keep only the rewrites
  // the parsed copy places in an import or re-export after its specifier,
  // and parse again with those alone, leaving every string as written.
  const candidates = [...source.matchAll(assertAttributes)].map(match => match.index + match[1].length);
  if (candidates.length === 0) return attempt(source);
  const rewrite = positions => {
    let text = source;
    for (const at of positions) text = `${text.slice(0, at)}with  ${text.slice(at + 'assert'.length)}`;
    return text;
  };
  const ast = attempt(rewrite(candidates));
  const declarations = ast.program.body.filter(node => node.source && /^(?:Import|ExportNamed|ExportAll)Declaration$/.test(node.type));
  const kept = candidates.filter(at => declarations.some(node => node.source.end <= at && at < node.end));
  return kept.length === candidates.length ? ast : attempt(rewrite(kept));
}

/**
 * Whether the source names the specifier as a quoted string anywhere. A
 * module can only import, re-export, or require it that way, so a module
 * that mentions it only otherwise, such as in a comment, does not use it,
 * even if it cannot be parsed (issue #70).
 */
const quoted = new RegExp(`(["'\`])${spelled.source}\\1`);
const quotesSpecifier = source => quoted.test(source);

/**
 * The parser and traversal recurse once per level of nesting, so deeply
 * nested expressions exhaust the call stack (issue #72). Name that, rather
 * than reporting a syntax error in code the host builds.
 */
function tooDeep(filename, cause) {
  return new BuildGatesError(codes.PARSE_FAILED,
    'the module nests expressions too deeply for Build Gates to compile: the JavaScript call stack ran out. '
    + 'Split the deepest expression into named parts.', { file: filename, cause });
}

/**
 * Run a Babel traversal, naming a stack overflow as too deep a nesting, and a
 * name declared twice, which the TypeScript parser leaves to the traversal. A
 * component's two scripts are read as one module, so they can't share a name either.
 */
function walkModule(ast, visitor, filename) {
  try {
    traverse(ast, visitor);
  } catch (error) {
    if (error instanceof RangeError) throw tooDeep(filename, error);
    if (error.message.startsWith('Duplicate declaration ')) {
      throw new BuildGatesError(codes.PARSE_FAILED, `could not read the module: ${error.message}.`, {
        file: filename, cause: error,
        hint: isCompiledComponent(filename) ? 'Two scripts of a component, or one script twice, declare this name. Rename one of them.' : 'Rename one of them.' });
    }
    throw error;
  }
}

/** Node properties that hold no child nodes, or only comments. */
const leafKeys = new Set(['loc', 'extra', 'leadingComments', 'trailingComments', 'innerComments', 'comments', 'tokens']);

/** Add a node's child nodes to `stack`. */
function pushChildren(node, stack) {
  for (const key in node) {
    if (leafKeys.has(key)) continue;
    const value = node[key];
    if (Array.isArray(value)) {
      for (const item of value) if (typeof item?.type === 'string') stack.push(item);
    } else if (typeof value?.type === 'string') {
      stack.push(value);
    }
  }
}

/**
 * The calls of the imported names, by name, when a plain walk is enough to know
 * them (issue #159): every identifier with one of the names is the callee of a
 * call, and nothing but `skip`, the static imports and type-only re-exports,
 * refers to the module. Declaring another binding, or any other use of a name,
 * takes an identifier that is not a callee, so then there is neither. Otherwise
 * undefined, and the scopes that a Babel traversal builds have to tell.
 */
function directCalls(ast, names, skip) {
  const calls = new Map([...names].map(name => [name, []]));
  const callees = new Set();
  const stack = ast.program.body.filter(node => !skip.has(node));
  while (stack.length > 0) {
    const node = stack.pop();
    if (refersToModule(node)) return undefined;
    if (node.type === 'CallExpression' && node.callee.type === 'Identifier' && names.has(node.callee.name)) {
      calls.get(node.callee.name).push(node);
      callees.add(node.callee);
    } else if ((node.type === 'Identifier' || node.type === 'JSXIdentifier') && names.has(node.name) && !callees.has(node)) {
      return undefined;
    }
    pushChildren(node, stack);
  }
  return calls;
}

/** Whether a node is an import, a re-export, or a call that names the module, whatever `require` is there. */
function refersToModule(node) {
  switch (node.type) {
    case 'ImportDeclaration':
    case 'ExportNamedDeclaration':
    case 'ExportAllDeclaration':
    case 'ImportExpression':
      return isSpecifierLiteral(node.source);
    case 'CallExpression':
      return (node.callee.type === 'Import' || (node.callee.type === 'Identifier' && node.callee.name === 'require'))
        && isSpecifierLiteral(node.arguments[0]);
    case 'TSExternalModuleReference':
      return isSpecifierLiteral(node.expression);
    default:
      return false;
  }
}

/**
 * Whether any node could refer to the compile-time module: the specifier as
 * the source of an import or export, the argument of an import(), require()
 * or import-equals. A plain walk, without the scopes a Babel traversal
 * builds, so a module that only mentions the specifier, in a comment or an
 * unrelated string, is cheap to rule out (issue #72). Every node the full
 * checks below report passes this one.
 */
function mayReference(ast) {
  const stack = [ast.program];
  while (stack.length > 0) {
    const node = stack.pop();
    if (refersToModule(node)) return true;
    pushChildren(node, stack);
  }
  return false;
}

function isSpecifierLiteral(node) {
  if (node?.type === 'StringLiteral') return node.value === COMPILE_TIME_SPECIFIER;
  return node?.type === 'TemplateLiteral' && node.expressions.length === 0
    && node.quasis[0].value.cooked === COMPILE_TIME_SPECIFIER;
}

function isTypeOnlyPosition(path) {
  return Boolean(path.findParent(parent => parent.isTSType() || parent.isTSTypeAnnotation()
    || parent.isTSInterfaceDeclaration() || parent.isTSTypeAliasDeclaration()
    || parent.isTSDeclareFunction()));
}

/**
 * A TypeScript re-export that only types use: `export type { env } from`,
 * `export type * from`, or `export { type env } from` with every specifier a
 * type. Every host erases it, as it does `import type` (issue #71).
 */
function isTypeOnlyExport(node) {
  if (node.exportKind === 'type') return true;
  const specifiers = node.specifiers ?? [];
  return specifiers.length > 0 && specifiers.every(specifier => specifier.exportKind === 'type');
}

/** `import type`, or an import whose every specifier is a `type`. */
function isTypeOnlyImport({ importKind, specifiers }) {
  return importKind === 'type' || (specifiers.length > 0 && specifiers.every(specifier => specifier.importKind === 'type'));
}

/**
 * Find every module-level reference to the compile-time specifier other than
 * a static import: re-exports, dynamic import, require, and TypeScript
 * import-equals declarations.
 */
function otherModuleReferences(ast, filename) {
  const found = [];
  walkModule(ast, otherReferenceVisitor(found), filename);
  return found;
}

/** The visitor otherModuleReferences runs, also run as part of transform's one traversal. */
function otherReferenceVisitor(found) {
  return {
    ExportNamedDeclaration(path) {
      if (isSpecifierLiteral(path.node.source)) found.push({ node: path.node, use: 're-export', typeOnly: isTypeOnlyExport(path.node) });
    },
    ExportAllDeclaration(path) {
      if (isSpecifierLiteral(path.node.source)) found.push({ node: path.node, use: 're-export', typeOnly: isTypeOnlyExport(path.node) });
    },
    ImportExpression(path) {
      if (isSpecifierLiteral(path.node.source)) found.push({ node: path.node, use: 'dynamic import' });
    },
    CallExpression(path) {
      const { callee, arguments: [first] } = path.node;
      if (!isSpecifierLiteral(first)) return;
      if (callee.type === 'Import') found.push({ node: path.node, use: 'dynamic import' });
      else if (callee.type === 'Identifier' && callee.name === 'require'
        && !path.scope.hasBinding('require', { noGlobals: true })) {
        found.push({ node: path.node, use: 'require' });
      }
    },
    TSImportEqualsDeclaration(path) {
      const reference = path.node.moduleReference;
      if (reference.type === 'TSExternalModuleReference' && isSpecifierLiteral(reference.expression)) {
        found.push({ node: path.node, use: 'import-equals declaration' });
      }
    },
  };
}

/**
 * Whether a module refers to the compile-time API: an import, re-export,
 * dynamic import, require, or import-equals of it, not just a mention in a
 * comment or string. A module that cannot be parsed counts as referring to it
 * if it names the specifier as a quoted string.
 *
 * With `runtimeOnly`, an import or re-export that only types use does not
 * count: a host erases it, so nothing has to compile it.
 *
 * @param {string} source
 * @param {string} filename
 * @param {{ runtimeOnly?: boolean }} [options]
 */
export function referencesCompileTime(source, filename, { runtimeOnly = false } = {}) {
  if (!mentionsSpecifier(source)) return false;
  const view = viewOf(source, filename);
  let ast;
  try {
    ast = parseModule(view.text, filename, view.filename);
  } catch {
    return quotesSpecifier(view.text);
  }
  return mayReference(ast) && (ast.program.body.some(node => node.type === 'ImportDeclaration'
    && node.source.value === COMPILE_TIME_SPECIFIER && !(runtimeOnly && isTypeOnlyImport(node)))
    || otherModuleReferences(ast, filename).some(({ typeOnly }) => !(runtimeOnly && typeOnly)));
}

/** The parsed module of a file, with what of it is a component's script: all of it in a plain module. */
export function parseSource(source, filename) {
  const { text, filename: kind, scripts } = viewOf(source, filename);
  return { ast: parseModule(text, filename, kind), scripts };
}

/**
 * Replace each `env('NAME')` call imported from `build-gates/compile-time`
 * with `true` when NAME is the target and `false` otherwise, and remove the
 * compile-time imports.
 *
 * Returns `null` when the module does not import, re-export, or require the
 * specifier, such as one that only mentions it in a comment or a string,
 * so the host builds it as written. Throws a
 * `BuildGatesError` listing every problem when the module uses the API in an
 * unsupported way. Nothing is emitted for a module with any problem.
 *
 * @param {string} source
 * @param {{
 *   filename: string,
 *   resolution: { config: { environments: readonly string[] }, target: string },
 *   sourceMap?: boolean,
 *   stamp?: string,
 *   onCall?: (call: { names: string[], environments: string[], line: number, column: number }, node: object) => void,
 * }} options `resolution` is the result of `resolveBuildGates`. `stamp`, from
 *   `targetStamp`, is appended as a legal comment (ADR 0016). `onCall` gets each
 *   call it replaces, in no particular order, with the environments where it is true.
 * @returns {{ code: string, map: object | null } | null}
 */
export function transform(source, { filename, resolution, sourceMap = true, stamp, onCall }) {
  const { config, target } = resolution;
  const { environments } = config;
  if (!environments.includes(target)) {
    throw new BuildGatesError(codes.UNKNOWN_TARGET,
      `target ${quoteName(target)} is not a configured environment.`, { file: filename });
  }
  if (!mentionsSpecifier(source)) return null;

  const view = viewOf(source, filename);
  let ast;
  try {
    ast = parseModule(view.text, filename, view.filename);
  } catch (error) {
    // Syntax Build Gates cannot parse, in a module that only mentions the
    // specifier, is the host's to build or reject.
    if (!quotesSpecifier(view.text)) return null;
    throw error;
  }
  // A module that only mentions the specifier, in a comment or a string, is
  // the host's: skip the traversal and the source map (issue #72).
  if (!mayReference(ast)) return null;
  const problems = [];
  const report = (code, node, message) => problems.push({
    code, message, file: filename, line: node.loc.start.line, column: node.loc.start.column + 1,
  });
  for (const at of view.missed) {
    const lines = source.slice(0, at).split(/\r\n|[\n\r\u2028\u2029]/);
    problems.push({ code: codes.UNSUPPORTED_USE, file: filename, line: lines.length, column: lines.at(-1).length + 1,
      message: 'this is outside of the code that Build Gates reads in a component, or uses the import as a component. If it is text, show it from a string, as in {{ "text" }}.' });
  }
  const edits = new MagicString(source, { filename });

  const imports = ast.program.body.filter(node => node.type === 'ImportDeclaration'
    && node.source.value === COMPILE_TIME_SPECIFIER);
  // Type-only re-exports are removed like imports (issue #71). Left to the
  // host, `export { type env } from` can become `export {} from` under
  // verbatimModuleSyntax, which still loads the specifier. Re-exports are
  // top-level, so the body lists them without a traversal.
  const typeReexports = ast.program.body.filter(node => (node.type === 'ExportNamedDeclaration'
    || node.type === 'ExportAllDeclaration') && isSpecifierLiteral(node.source) && isTypeOnlyExport(node));

  // Removing the last import or export would turn the module into a script:
  // hosts that infer the module type, such as Webpack, then drop strict mode,
  // and TypeScript treats top-level names as global. Type-only imports and
  // exports are erased later, so they do not keep the module a module.
  const removed = new Set([...imports, ...typeReexports]);
  const keepsModuleSyntax = ast.program.body.some(node => !removed.has(node)
    && moduleSyntax.has(node.type) && node.importKind !== 'type' && node.exportKind !== 'type');
  // A component's script is always a module, and Vue's setup script can't export.
  let marker = keepsModuleSyntax || view.text !== source ? ';' : 'export {};';

  const locals = new Set();
  for (const declaration of imports) {
    if (declaration.specifiers.length === 0) {
      report(codes.UNSUPPORTED_USE, declaration,
        `a side-effect import of ${COMPILE_TIME_SPECIFIER} has no effect; remove it.`);
    }
    for (const specifier of declaration.specifiers) {
      const imported = specifier.type === 'ImportSpecifier'
        ? specifier.imported.name ?? specifier.imported.value
        : undefined;
      if (imported !== API) {
        const kind = specifier.type === 'ImportNamespaceSpecifier' ? 'a namespace import'
          : specifier.type === 'ImportDefaultSpecifier' ? 'a default import'
            : `the export ${JSON.stringify(imported)}`;
        report(codes.UNSUPPORTED_USE, specifier,
          `${kind} of ${COMPILE_TIME_SPECIFIER} is not supported; import { ${API} } by name.`);
        continue;
      }
      locals.add(specifier.local.name);
    }
    // A statement keeps the boundary, so ASI cannot join the statements on
    // either side, as in `foo()` followed by `[x].forEach(f)`.
    edits.overwrite(declaration.start, declaration.end, marker);
    marker = ';';
  }
  for (const { start, end } of view.repeated) edits.overwrite(start, end, ';');
  for (const node of typeReexports) {
    edits.overwrite(node.start, node.end, marker);
    marker = ';';
  }

  /** Replace a direct call, or report what is wrong with its arguments. */
  const compileCall = (name, call) => {
    // env('A') is true in an A build; env('A', 'B') in an A or a B build.
    // A group stands for its environments (ADR 0013).
    const args = call.arguments;
    const literal = argument => argument.type === 'StringLiteral'
      || (argument.type === 'TemplateLiteral' && argument.expressions.length === 0);
    if (args.length === 0 || !args.every(literal)) {
      report(codes.INVALID_ARGUMENT, call,
        `${name}() takes one or more string literal arguments; found \`${excerpt(source, call)}\`.`);
      return;
    }
    const values = args.map(argument =>
      (argument.type === 'StringLiteral' ? argument.value : argument.quasis[0].value.cooked));
    const repeated = values.find((value, index) => values.indexOf(value) !== index);
    if (repeated !== undefined) {
      report(codes.INVALID_ARGUMENT, call,
        `${name}() names ${JSON.stringify(repeated)} more than once; found \`${excerpt(source, call)}\`.`);
      return;
    }
    const expanded = values.map(value => environmentsOf(config, value));
    const unknown = args.filter((_, index) => expanded[index] === undefined);
    for (const argument of unknown) {
      const value = values[args.indexOf(argument)];
      report(codes.UNKNOWN_ENVIRONMENT, argument, `${quoteName(value)} is not a configured ${
        config.groups ? 'environment or group' : 'environment'}. ${configured(config)}`);
    }
    if (unknown.length > 0) return;
    onCall?.({ names: values, line: call.loc.start.line, column: call.loc.start.column + 1,
      environments: environments.filter(environment => expanded.some(names => names.includes(environment))) }, call);
    const value = expanded.some(names => names.includes(target));
    edits.overwrite(call.start, call.end, replacement(source, call, value));
  };

  // Most modules only call the names. Building scopes takes longer than all
  // the rest, so do that only when something else could be meant (issue #159).
  const simple = directCalls(ast, locals, removed);
  for (const [name, calls] of simple ?? []) {
    for (const call of calls) compileCall(name, call);
  }

  // One traversal finds every reference to each imported name, and the
  // other references to the module: a traversal per name made aliases cost
  // quadratically (issue #72).
  const others = [];
  const bindings = new Map();
  const visitor = {
    ...otherReferenceVisitor(others),
    Program(program) {
      for (const name of locals) {
        const binding = program.scope.getBinding(name);
        bindings.set(name, { binding, references: new Set(binding.referencePaths) });
      }
    },
    // Babel does not record every reference, so also resolve each
    // referenced identifier in the module to its binding.
    ReferencedIdentifier(path) {
      const entry = bindings.get(path.node.name);
      if (entry && path.scope.getBinding(path.node.name) === entry.binding) entry.references.add(path);
    },
  };
  if (!simple) walkModule(ast, visitor, filename);
  for (const { node, use, typeOnly } of others) {
    if (typeOnly) continue;
    report(codes.UNSUPPORTED_USE, node,
      `${use} of ${COMPILE_TIME_SPECIFIER} is not supported; use import { ${API} } from '${COMPILE_TIME_SPECIFIER}'.`);
  }
  for (const [name, { binding, references }] of bindings) {
    for (const violation of binding.constantViolations) {
      report(codes.UNSUPPORTED_USE, violation.node, `${name} is a compile-time import and cannot be reassigned.`);
    }
    for (const reference of references) {
      if (isTypeOnlyPosition(reference)) continue;
      const call = reference.parentPath;
      if (!call.isCallExpression() || call.node.callee !== reference.node) {
        report(codes.UNSUPPORTED_USE, reference.node,
          `${name} can only be called directly, as ${name}('NAME'); found \`${excerpt(source, reference.parent)}\`.`);
        continue;
      }
      compileCall(name, call.node);
    }
  }

  if (problems.length > 0) {
    problems.sort((a, b) => a.line - b.line || a.column - b.column);
    const [first] = problems;
    throw new BuildGatesError(first.code, first.message, { ...first, diagnostics: problems });
  }

  // After the last statement, so no mapping moves (ADR 0016).
  if (stamp !== undefined) {
    const end = view.end ?? source.length;
    edits.appendLeft(end, `${source[end - 1] === '\n' ? '' : '\n'}${stampComment(stamp)}\n`);
  }
  const code = edits.toString();
  assertNoResidualImport(code, filename);
  return {
    code,
    map: sourceMap
      ? JSON.parse(edits.generateMap({ source: filename, includeContent: true, hires: 'boundary' }).toString())
      : null,
  };
}

export const moduleSyntax = new Set([
  'ImportDeclaration', 'ExportNamedDeclaration', 'ExportDefaultDeclaration', 'ExportAllDeclaration',
  'TSExportAssignment', 'TSImportEqualsDeclaration',
]);

/** The configured names, for a diagnostic. */
function configured({ environments, groups }) {
  const list = names => names.map(quoteName).join(', ');
  return `Configured: ${list(environments)}.${groups ? ` Groups: ${list(Object.keys(groups))}.` : ''}`;
}

/** Internal invariant: a transformed module never imports the compile-time specifier. */
function assertNoResidualImport(code, filename) {
  if (!mentionsSpecifier(code)) return;
  const view = viewOf(code, filename);
  const ast = parseModule(view.text, filename, view.filename);
  const residual = mayReference(ast) && (ast.program.body.some(node => node.type === 'ImportDeclaration'
    && node.source.value === COMPILE_TIME_SPECIFIER) || otherModuleReferences(ast, filename).some(({ typeOnly }) => !typeOnly));
  if (residual) {
    throw new BuildGatesError(codes.RESIDUAL_IMPORT,
      `the compile-time import survived transformation. This is a Build Gates bug.`, { file: filename });
  }
}
