import { buildGates } from 'build-gates/vite';

// `BUILD_GATES_TARGET=E3 vite build` selects the target. Pass
// buildGates({ target }) to set it in the config instead.
export default {
  plugins: [buildGates()],
  build: {
    sourcemap: true,
    modulePreload: { polyfill: false },
  },
};
