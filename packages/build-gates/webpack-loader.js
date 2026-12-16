import { BuildGatesError, codes, mentionsSpecifier, transform } from '#core';

const STATE = Symbol.for('build-gates.webpack.state');
const STAMP = Symbol.for('build-gates.webpack.stamp');

/**
 * The pre-loader that BuildGatesPlugin adds. It is not meant to be configured
 * directly: without the plugin it has no target and fails.
 */
export default function buildGatesLoader(source, inputMap) {
  const state = this[STATE];
  if (!state || !(state.resolution || state.error)) {
    throw new BuildGatesError(codes.CONFLICTING_INTEGRATION, state
      ? 'BuildGatesPlugin did not resolve a target before compiling. Start builds with run() or watch().'
      : 'the Build Gates loader ran without BuildGatesPlugin. Add the plugin instead of the loader.',
    { file: this.resourcePath });
  }
  if (!mentionsSpecifier(source)) {
    this.callback(null, source, inputMap);
    return;
  }

  // Modules that use Build Gates depend on the config and its imports:
  // editing one rebuilds them.
  for (const file of state.files ?? []) this.addDependency(file);
  if (state.error) throw state.error;

  const result = transform(source, {
    filename: this.resourcePath, resolution: state.resolution, sourceMap: this.sourceMap, stamp: this[STAMP],
  });
  // null: a module that only mentions the specifier and that Build Gates
  // cannot parse is passed on unchanged (#70).
  if (!result) {
    this.callback(null, source, inputMap);
    return;
  }
  this.callback(null, result.code, result.map ?? undefined);
}
