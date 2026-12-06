// The same with @swc/jest after Build Gates.
export default {
  testEnvironment: 'node',
  transform: {
    '\\.[jt]sx?$': ['build-gates/jest', {
      transformer: '@swc/jest',
      transformerOptions: { jsc: { parser: { syntax: 'typescript' } } },
    }],
  },
};
