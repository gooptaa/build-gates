import { BuildGatesPlugin } from 'build-gates/webpack';

const target = process.env.BUILD_GATES_TARGET;

export default {
  distDir: target ? `.next/${target}` : '.next',
  webpack(config) {
    config.plugins.push(new BuildGatesPlugin());
    return config;
  },
};
