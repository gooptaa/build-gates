const { basename } = require('node:path');
const ts = require('typescript');
const { resolveFixture, rewriteFixture, transpile } = require('./transform.cjs');

exports.createTransformer = ({ mode, root, target, config }) => {
  const resolution = mode === 'omitted' ? undefined : resolveFixture({ root, target, config });
  return {
    process(source, filename, { supportsStaticESM }) {
      const code = mode === 'configured' && basename(filename) === 'flags.ts'
        ? rewriteFixture(source, resolution)
        : source;
      const format = supportsStaticESM ? ts.ModuleKind.ESNext : ts.ModuleKind.CommonJS;
      return { code: transpile(code, filename, format) };
    },
  };
};
