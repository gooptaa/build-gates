const { basename } = require('node:path');
const ts = require('typescript');
const { compileFixture, resolveFixture, transpile } = require('./transform.cjs');

exports.createTransformer = ({ mode, root, target, config }) => {
  const resolution = mode === 'omitted' ? undefined : resolveFixture({ root, target, config });
  return {
    process(source, filename, { supportsStaticESM }) {
      const code = mode === 'configured' && basename(filename) === 'flags.ts'
        ? compileFixture(source, filename, resolution).code
        : source;
      const format = supportsStaticESM ? ts.ModuleKind.ESNext : ts.ModuleKind.CommonJS;
      return { code: transpile(code, filename, format) };
    },
  };
};
