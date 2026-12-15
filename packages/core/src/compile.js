import { extname } from 'node:path';

import { parse } from '@babel/parser';
import traverseModule from '@babel/traverse';
import MagicString from 'magic-string';

import { environmentsOf } from './config.js';
import { BuildGatesError, codes } from './diagnostics.js';

const traverse = traverseModule.default ?? traverseModule;

/** The compile-only module specifier that applications import `env` from. */
export const COMPILE_TIME_SPECIFIER = 'build-gates/compile-time';

const API = 'env';

const parserPlugins = {
  '.js': ['jsx'],
  '.jsx': ['jsx'],
  '.mjs': ['jsx'],
  '.cjs': ['jsx'],
  '.ts': ['typescript', 'decorators-legacy'],
  '.mts': ['typescript', 'decorators-legacy'],
  '.cts': ['typescript', 'decorators-legacy'],
  '.tsx': ['typescript', 'jsx', 'decorators-legacy'],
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

function parseModule(source, filename) {
  const plugins = parserPlugins[extname(filename).toLowerCase()];
  if (!plugins) {
    throw new BuildGatesError(codes.PARSE_FAILED,
      `cannot parse a module with this extension; supported: ${supportedExtensions.join(', ')}.`,
      { file: filename });
  }
  try {
    return parse(source, { sourceType: 'unambiguous', sourceFilename: filename, plugins });
  } catch (cause) {
    const { line, column } = cause.loc ?? {};
    throw new BuildGatesError(codes.PARSE_FAILED, `could not parse the module: ${cause.message}`, {
      file: filename, line, column: column === undefined ? undefined : column + 1, cause,
    });
  }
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

/**
 * Find every module-level reference to the compile-time specifier other than
 * a static import: re-exports, dynamic import, require, and TypeScript
 * import-equals declarations.
 */
function otherModuleReferences(ast) {
  const found = [];
  traverse(ast, {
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
  });
  return found;
}

/**
 * Whether a module refers to the compile-time API: an import, re-export,
 * dynamic import, require, or import-equals of it, not just a mention in a
 * comment or string. A module that cannot be parsed counts as referring to it.
 *
 * @param {string} source
 * @param {string} filename
 */
export function referencesCompileTime(source, filename) {
  if (!source.includes(COMPILE_TIME_SPECIFIER)) return false;
  let ast;
  try {
    ast = parseModule(source, filename);
  } catch {
    return true;
  }
  return ast.program.body.some(node => node.type === 'ImportDeclaration'
    && node.source.value === COMPILE_TIME_SPECIFIER) || otherModuleReferences(ast).length > 0;
}

/**
 * Replace each `env('NAME')` call imported from `build-gates/compile-time`
 * with `true` when NAME is the target and `false` otherwise, and remove the
 * compile-time imports.
 *
 * Returns `null` when the module never mentions the specifier. Throws a
 * `BuildGatesError` listing every problem when the module uses the API in an
 * unsupported way. Nothing is emitted for a module with any problem.
 *
 * @param {string} source
 * @param {{
 *   filename: string,
 *   resolution: { config: { environments: readonly string[] }, target: string },
 *   sourceMap?: boolean,
 * }} options `resolution` is the result of `resolveBuildGates`.
 * @returns {{ code: string, map: object | null } | null}
 */
export function transform(source, { filename, resolution, sourceMap = true }) {
  const { config, target } = resolution;
  const { environments } = config;
  if (!environments.includes(target)) {
    throw new BuildGatesError(codes.UNKNOWN_TARGET,
      `target ${JSON.stringify(target)} is not a configured environment.`, { file: filename });
  }
  if (!source.includes(COMPILE_TIME_SPECIFIER)) return null;

  const ast = parseModule(source, filename);
  const problems = [];
  const report = (code, node, message) => problems.push({
    code, message, file: filename, line: node.loc.start.line, column: node.loc.start.column + 1,
  });
  const edits = new MagicString(source, { filename });

  const imports = ast.program.body.filter(node => node.type === 'ImportDeclaration'
    && node.source.value === COMPILE_TIME_SPECIFIER);
  // Type-only re-exports are removed like imports (issue #71). Left to the
  // host, `export { type env } from` can become `export {} from` under
  // verbatimModuleSyntax, which still loads the specifier.
  const typeReexports = [];
  for (const { node, use, typeOnly } of otherModuleReferences(ast)) {
    if (typeOnly) {
      typeReexports.push(node);
      continue;
    }
    report(codes.UNSUPPORTED_USE, node,
      `${use} of ${COMPILE_TIME_SPECIFIER} is not supported; use import { ${API} } from '${COMPILE_TIME_SPECIFIER}'.`);
  }

  // Removing the last import or export would turn the module into a script:
  // hosts that infer the module type, such as Webpack, then drop strict mode,
  // and TypeScript treats top-level names as global. Type-only imports and
  // exports are erased later, so they do not keep the module a module.
  const removed = new Set([...imports, ...typeReexports]);
  const keepsModuleSyntax = ast.program.body.some(node => !removed.has(node)
    && moduleSyntax.has(node.type) && node.importKind !== 'type' && node.exportKind !== 'type');
  let marker = keepsModuleSyntax ? ';' : 'export {};';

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
  for (const node of typeReexports) {
    edits.overwrite(node.start, node.end, marker);
    marker = ';';
  }

  traverse(ast, {
    Program(program) {
      for (const name of locals) {
        const binding = program.scope.getBinding(name);
        const references = new Set(binding.referencePaths);
        // Babel does not record every reference, so also resolve each
        // referenced identifier in the module to its binding.
        program.traverse({
          ReferencedIdentifier(path) {
            if (path.node.name === name && path.scope.getBinding(name) === binding) references.add(path);
          },
        });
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
          // env('A') is true in an A build; env('A', 'B') in an A or a B build.
          // A group stands for its environments (ADR 0013).
          const args = call.node.arguments;
          const literal = argument => argument.type === 'StringLiteral'
            || (argument.type === 'TemplateLiteral' && argument.expressions.length === 0);
          if (args.length === 0 || !args.every(literal)) {
            report(codes.INVALID_ARGUMENT, call.node,
              `${name}() takes one or more string literal arguments; found \`${excerpt(source, call.node)}\`.`);
            continue;
          }
          const values = args.map(argument =>
            (argument.type === 'StringLiteral' ? argument.value : argument.quasis[0].value.cooked));
          const repeated = values.find((value, index) => values.indexOf(value) !== index);
          if (repeated !== undefined) {
            report(codes.INVALID_ARGUMENT, call.node,
              `${name}() names ${JSON.stringify(repeated)} more than once; found \`${excerpt(source, call.node)}\`.`);
            continue;
          }
          const expanded = values.map(value => environmentsOf(config, value));
          const unknown = args.filter((_, index) => expanded[index] === undefined);
          for (const argument of unknown) {
            const value = values[args.indexOf(argument)];
            report(codes.UNKNOWN_ENVIRONMENT, argument, `${JSON.stringify(value)} is not a configured ${
              config.groups ? 'environment or group' : 'environment'}. ${configured(config)}`);
          }
          if (unknown.length > 0) continue;
          const value = expanded.some(names => names.includes(target));
          edits.overwrite(call.node.start, call.node.end, replacement(source, call.node, value));
        }
      }
    },
  });

  if (problems.length > 0) {
    problems.sort((a, b) => a.line - b.line || a.column - b.column);
    const [first] = problems;
    throw new BuildGatesError(first.code, first.message, { ...first, diagnostics: problems });
  }

  const code = edits.toString();
  assertNoResidualImport(code, filename);
  return {
    code,
    map: sourceMap
      ? JSON.parse(edits.generateMap({ source: filename, includeContent: true, hires: true }).toString())
      : null,
  };
}

const moduleSyntax = new Set([
  'ImportDeclaration', 'ExportNamedDeclaration', 'ExportDefaultDeclaration', 'ExportAllDeclaration',
  'TSExportAssignment', 'TSImportEqualsDeclaration',
]);

/** The configured names, for a diagnostic. */
function configured({ environments, groups }) {
  const list = names => names.map(name => JSON.stringify(name)).join(', ');
  return `Configured: ${list(environments)}.${groups ? ` Groups: ${list(Object.keys(groups))}.` : ''}`;
}

/** Internal invariant: a transformed module never imports the compile-time specifier. */
function assertNoResidualImport(code, filename) {
  if (!code.includes(COMPILE_TIME_SPECIFIER)) return;
  const ast = parseModule(code, filename);
  const residual = ast.program.body.some(node => node.type === 'ImportDeclaration'
    && node.source.value === COMPILE_TIME_SPECIFIER) || otherModuleReferences(ast).some(({ typeOnly }) => !typeOnly);
  if (residual) {
    throw new BuildGatesError(codes.RESIDUAL_IMPORT,
      `the compile-time import survived transformation. This is a Build Gates bug.`, { file: filename });
  }
}
