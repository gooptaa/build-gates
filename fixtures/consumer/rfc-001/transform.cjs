const { resolveBuildGates } = require('@build-gates/core');
const ts = require('typescript');

const specifier = 'build-gates/compile-time';

// Resolve the consumer's config and the adapter-supplied target through the
// shared core. An empty env keeps the developer's shell out of the results.
function resolveFixture({ root, target, config }) {
  return resolveBuildGates({ cwd: root, options: { target, config }, env: {} });
}

// This transform is deliberately limited to the exact fixture import and call
// shapes. The compiler MVP will handle scopes, diagnostics, and source maps.
function rewriteFixture(source, { config, target }) {
  const declaration = "import { env } from 'build-gates/compile-time';";
  const code = source.replace(declaration, '').replace(/\benv\('([^']*)'\)/g, (_, name) => {
    if (!config.environments.includes(name)) {
      throw new Error(`Unknown environment ${JSON.stringify(name)} in RFC-001 fixture`);
    }
    return String(name === target);
  });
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

module.exports = { resolveFixture, rewriteFixture, specifier, transpile };
