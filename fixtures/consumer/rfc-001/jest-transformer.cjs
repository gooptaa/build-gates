const { basename } = require('node:path');
const ts = require('typescript');
const { rewriteFixture, transpile, validateTarget } = require('./transform.cjs');

exports.createTransformer = ({ mode, target }) => ({
  process(source, filename, { supportsStaticESM }) {
    if (mode !== 'omitted') {
      validateTarget(target);
    }
    const code = mode === 'configured' && basename(filename) === 'flags.ts'
      ? rewriteFixture(source, target)
      : source;
    const format = supportsStaticESM ? ts.ModuleKind.ESNext : ts.ModuleKind.CommonJS;
    return { code: transpile(code, filename, format) };
  },
});
