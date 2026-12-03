const { COMPILE_TIME_SPECIFIER: specifier, resolveBuildGates, transform } = require('@build-gates/core');
const ts = require('typescript');

// Resolve the consumer's config and the adapter-supplied target through the
// shared core. An empty env keeps the developer's shell out of the results.
function resolveFixture({ root, target, config }) {
  return resolveBuildGates({ cwd: root, options: { target, config }, env: {} });
}

// Run the shared compiler. Every fixture module imports the compile-time API,
// so a module the compiler leaves untouched indicates a broken fixture.
function compileFixture(source, filename, resolution) {
  const result = transform(source, { filename, resolution });
  if (!result) throw new Error(`Fixture module ${filename} does not use Build Gates`);
  return result;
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

module.exports = { compileFixture, resolveFixture, specifier, transpile };
