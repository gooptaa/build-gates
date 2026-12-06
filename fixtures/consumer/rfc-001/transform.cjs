const { COMPILE_TIME_SPECIFIER: specifier } = require('@build-gates/core');
const ts = require('typescript');

// Transpiles the fixture's TypeScript after Build Gates, for the hosts whose
// own TypeScript step the fixture does not configure. Build Gates itself
// always comes from the packed adapters.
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

module.exports = { specifier, transpile };
