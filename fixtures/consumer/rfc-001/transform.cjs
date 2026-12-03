const ts = require('typescript');

const targets = new Set(['E2', 'E3']);
const specifier = 'build-gates/compile-time';

function validateTarget(target) {
  if (!targets.has(target)) {
    throw new Error('Build Gates fixture requires an explicit E2 or E3 target');
  }
}

// This transform is deliberately limited to the exact fixture import and call
// shapes. The compiler MVP will handle scopes, diagnostics, and source maps.
function rewriteFixture(source, target) {
  validateTarget(target);
  const declaration = "import { env } from 'build-gates/compile-time';";
  const code = source.replace(declaration, '').replace(/\benv\('(E[23])'\)/g,
    (_, name) => String(name === target));
  if (code === source || code.includes(specifier) || /\benv\b/.test(code)) {
    throw new Error('Unexpected compile-time syntax in RFC-001 fixture');
  }
  return code;
}

function transpile(source, filename, format = ts.ModuleKind.ESNext) {
  return ts.transpileModule(source, {
    fileName: filename,
    compilerOptions: {
      module: format,
      target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.React,
      jsxFactory: 'render',
      verbatimModuleSyntax: format === ts.ModuleKind.ESNext,
    },
  }).outputText;
}

module.exports = { rewriteFixture, specifier, transpile, validateTarget };
