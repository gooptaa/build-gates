// Transpiles the fixture's TypeScript for Jest, as ts-jest or babel-jest
// would. It knows nothing about Build Gates: build-gates/jest runs it after
// compiling, and the omitted and skipped cases run it alone.
const ts = require('typescript');
const { transpile } = require('./transform.cjs');

exports.process = (source, filename, { supportsStaticESM }) => ({
  code: transpile(source, filename, supportsStaticESM ? ts.ModuleKind.ESNext : ts.ModuleKind.CommonJS),
});
