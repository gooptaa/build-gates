const { rewriteFixture, transpile } = require('./transform.cjs');

module.exports = function fixtureLoader(source) {
  const { resolution } = this.getOptions();
  return resolution ? rewriteFixture(source, resolution) : transpile(source, this.resourcePath);
};
