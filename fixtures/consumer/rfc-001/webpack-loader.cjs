const { transpile } = require('./transform.cjs');

module.exports = function fixtureLoader(source) {
  return transpile(source, this.resourcePath);
};
