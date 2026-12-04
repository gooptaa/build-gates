import { nodeResolve } from '@rollup/plugin-node-resolve';
import { buildGates, failOnUnresolvedImport } from 'build-gates/rollup';

// `rollup -c --configTarget E3` selects the target. Without it, Build Gates
// reads BUILD_GATES_TARGET, and fails the build if neither is set.
export default (args = {}) => ({
  input: 'src/index.js',
  output: { file: 'dist/main.js', format: 'es', sourcemap: true },
  // Build Gates runs before resolution and any TypeScript or JSX plugin.
  plugins: [buildGates({ target: args.configTarget }), nodeResolve()],
  // Required for the supported profile, independently of the plugin: stock
  // Rollup only warns about an unresolved import and still writes the bundle.
  onwarn: failOnUnresolvedImport,
});
