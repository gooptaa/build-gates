const LIBRARIES = Symbol.for('build-gates.webpack.libraries');

/**
 * The pre-loader that BuildGatesPlugin adds for modules that a library's
 * build-gates.json lists. It records the stamp the manifest had when the
 * module was read, and passes the code on unchanged. The hosts can restore a
 * module of a package in node_modules after the package was compiled again
 * (issue #133), and only a loader's buildInfo survives in Rspack's cache.
 */
export default function buildGatesLibraryLoader(source, inputMap) {
  const stamp = this[LIBRARIES]?.recordedStamp(this.resourcePath);
  // A string key, as in webpack-loader.js: the persistent caches serialize buildInfo.
  if (stamp !== undefined && this._module?.buildInfo) this._module.buildInfo.buildGatesLibraryStamp = stamp;
  this.callback(null, source, inputMap);
}
