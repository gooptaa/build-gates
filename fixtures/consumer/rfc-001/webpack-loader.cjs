const { rewriteFixture, transpile } = require('./transform.cjs');

module.exports = function fixtureLoader(source) {
  const { rewrite, target } = this.getOptions();
  return rewrite ? rewriteFixture(source, target) : transpile(source, this.resourcePath);
};
