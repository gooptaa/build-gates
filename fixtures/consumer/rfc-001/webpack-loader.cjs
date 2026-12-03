const { compileFixture, transpile } = require('./transform.cjs');

module.exports = function fixtureLoader(source) {
  const { resolution } = this.getOptions();
  if (!resolution) return transpile(source, this.resourcePath);
  const { code, map } = compileFixture(source, this.resourcePath, resolution);
  this.callback(null, code, map);
};
