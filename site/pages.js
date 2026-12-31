// The sidebar: every page of docs/guide, in reading order. The build fails when a
// page is missing here.
export const sections = [
  ['Start here', [
    ['setup', 'Setup'],
    ['config', 'The config'],
    ['choosing', 'When to use it'],
    ['recipes', 'Recipes'],
    ['agents', 'Coding agents'],
  ]],
  ['Tools', [
    ['vite', 'Vite and Vitest'],
    ['components', 'Vue and Svelte'],
    ['nextjs', 'Next.js'],
    ['webpack', 'Webpack'],
    ['module-federation', 'Module Federation'],
    ['rspack', 'Rspack'],
    ['rollup', 'Rollup'],
    ['esbuild', 'esbuild'],
    ['more-bundlers', 'Rsbuild, tsup and more'],
    ['jest', 'Jest'],
    ['typescript', 'TypeScript'],
    ['eslint', 'ESLint'],
  ]],
  ['Know what it does', [
    ['semantics', 'What it does to your code'],
    ['guarantees', 'Guarantees'],
    ['errors', 'Errors'],
    ['performance', 'Build-time cost'],
  ]],
  ['In a team', [
    ['ci', 'CI'],
    ['cli', 'The command line'],
    ['monorepos', 'Monorepos and caches'],
    ['libraries', 'Gated libraries'],
    ['manifest', 'The build manifest'],
    ['stability', 'Stability and support'],
  ]],
];
