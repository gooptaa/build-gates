// build-gates/jest compiles the modules that use Build Gates for the target,
// then hands every module to babel-jest, Jest's default transformer.
export default {
  testEnvironment: 'node',
  transform: {
    '\\.[jt]sx?$': ['build-gates/jest', { transformer: 'babel-jest' }],
  },
};
