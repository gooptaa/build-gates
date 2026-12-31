// What `build-gates init` writes and prints (issue #147): the config, and the
// code that each of the project's tools needs. It edits no existing file.
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, relative, sep } from 'node:path';

const configExtensions = ['.js', '.mjs', '.cjs', '.ts', '.mts', '.cts'];
const quote = name => (/['\\\n\r\u2028\u2029]/.test(name) ? JSON.stringify(name) : `'${name}'`);

const readJson = file => {
  try {
    return JSON.parse(readFileSync(file, 'utf8')) ?? {};
  } catch {
    return {};
  }
};
const dependencies = pkg => Object.keys({ ...pkg.dependencies, ...pkg.devDependencies, ...pkg.optionalDependencies });

/** Every directory from `start` up to `stop`, or to the root of the file system. */
function* upwards(start, stop) {
  for (let dir = start; ; dir = dirname(dir)) {
    yield dir;
    if (dir === stop || dirname(dir) === dir) return;
  }
}

const isModule = cwd => {
  for (const dir of upwards(cwd)) {
    if (existsSync(join(dir, 'package.json'))) return readJson(join(dir, 'package.json')).type === 'module';
  }
  return false;
};

/**
 * Whether an existing config is CommonJS. One with neither an import nor an
 * export, such as `exports.mode = 'production'`, is, unless its name or its
 * package makes it an ES module. A tool that bundles its config, such as Vite,
 * takes ES syntax in any package, so the file's own syntax comes first.
 */
const isCommonJs = (cwd, file, text) => /\.c[jt]s$/.test(file) || (text.trim() !== '' && !/\.m[jt]s$/.test(file)
  && !/^\s*(?:import\b(?!\s*[(.])|export\b)/m.test(text) && !(file.endsWith('.js') && isModule(cwd)));

/** The config to write: its name, which has to load as an ES module whatever the package's type, and its text. */
export const newConfig = (cwd, environments) => ({
  name: isModule(cwd) ? 'build-gates.config.js' : 'build-gates.config.mjs',
  text: `import { defineConfig } from 'build-gates/config';

export default defineConfig({
  environments: [${environments.map(quote).join(', ')}],
});
`,
});

/** The Jest transformer the project has. */
const jestTransformer = deps => ['ts-jest', '@swc/jest'].find(name => deps.includes(name)) ?? 'babel-jest';

/** The same for a config that is JSON. */
const jestJson = deps => JSON.stringify({ transform: { '\\.[jt]sx?$': ['build-gates/jest', { transformer: jestTransformer(deps) }] } }, null, 2);

/** Each tool: its config files, the plugin's import, and what to add to the config. */
const tools = [
  { name: 'Webpack', packages: ['webpack'], files: ['webpack.config'], subpath: 'build-gates/webpack',
    imported: '{ BuildGatesPlugin }', body: () => '  plugins: [new BuildGatesPlugin()],' },
  { name: 'Rspack', packages: ['@rspack/core'], files: ['rspack.config'], subpath: 'build-gates/webpack',
    imported: '{ BuildGatesPlugin }', body: () => '  plugins: [new BuildGatesPlugin()],' },
  { name: 'Rollup', packages: ['rollup'], files: ['rollup.config'], subpath: 'build-gates/rollup',
    imported: '{ buildGates, failOnUnresolvedImport }',
    body: () => '  plugins: [buildGates()], // Before plugins that compile TypeScript or JSX.\n  onwarn: failOnUnresolvedImport,',
    note: 'Keep the onwarn line: without it, Rollup writes the bundle even if the plugin is missing.' },
  { name: 'Vite', packages: ['vite'], files: ['vite.config'], subpath: 'build-gates/vite',
    imported: '{ buildGates }', body: () => '  plugins: [buildGates()],',
    note: 'If a worker uses env(), also add worker: { plugins: () => [buildGates()] }.' },
  // Without a config of its own, Vitest uses Vite's.
  { name: 'Vitest', packages: ['vitest'], files: ['vitest.config'], insteadOf: 'vite.config', subpath: 'build-gates/vite',
    imported: '{ buildGates }', body: () => '  plugins: [buildGates()],' },
  { name: 'Jest', packages: ['jest'], files: ['jest.config'], subpath: 'build-gates/jest',
    body: deps => `  transform: {\n    '\\\\.[jt]sx?$': ['build-gates/jest', { transformer: '${jestTransformer(deps)}' }],\n  },`,
    note: 'transformer names the one you use now, and transformerOptions holds its options.' },
  { name: 'esbuild', packages: ['esbuild'], files: [], subpath: 'build-gates/esbuild', imported: '{ buildGates }',
    code: "import { build } from 'esbuild';\nimport { buildGates } from 'build-gates/esbuild';\n\nawait build({\n  bundle: true,\n  plugins: [buildGates()], // Before plugins that load JavaScript or TypeScript.\n});" },
];

// Only Jest reads a JSON config.
const findConfigs = (cwd, bases) => bases.flatMap(base => [...configExtensions, ...(base === 'jest.config' ? ['.json'] : [])].map(ext => base + ext)).filter(name => existsSync(join(cwd, name)));

function snippet({ subpath, imported, body, code }, file, commonjs, deps) {
  if (code) return code;
  const line = !imported ? '' : commonjs ? `const ${imported} = require('${subpath}');\n\n` : `import ${imported} from '${subpath}';\n\n`;
  return `${line}${commonjs ? 'module.exports =' : 'export default'} {\n${body(deps)}\n};`;
}

/**
 * The steps left for a person: one for each config file of the project's own
 * tools that doesn't have the plugin yet. The tools are those with a config file
 * here or in this package.json, or else in one above it, up to the repository:
 * a tool that another one installed, such as Vite's esbuild, is not the
 * project's.
 */
export function adapterSteps(cwd, repository) {
  const here = dependencies(readJson(join(cwd, 'package.json')));
  const above = [...upwards(cwd, repository)].slice(1).flatMap(dir => dependencies(readJson(join(dir, 'package.json'))));
  const select = deps => tools.filter(({ packages, files }) =>
    packages.some(name => deps.includes(name)) || findConfigs(cwd, files).length > 0);
  const known = select(here).length > 0 ? here : repository ? above : [];
  const steps = [];
  const done = [];
  for (const tool of select(known)) {
    let files = findConfigs(cwd, tool.files);
    if (files.length === 0 && tool.insteadOf
      && (findConfigs(cwd, [tool.insteadOf]).length > 0 || known.includes('vite'))) continue;
    if (files.length === 0 && tool.name === 'Jest' && readJson(join(cwd, 'package.json')).jest) files = ['package.json'];
    const isNew = files.length === 0 && tool.files.length > 0;
    if (isNew) files = [`${tool.files[0]}${isModule(cwd) ? '.js' : '.mjs'}`];
    for (const file of files.length > 0 ? files : [undefined]) {
      const text = file && !isNew ? readFileSync(join(cwd, file), 'utf8') : '';
      if (text.includes(tool.subpath)) {
        done.push({ tool: tool.name, file });
        continue;
      }
      const commonjs = isCommonJs(cwd, file ?? '', text);
      const code = file === 'package.json' ? `"jest": ${jestJson(known)}`
        : file?.endsWith('.json') ? jestJson(known)
        : snippet(tool, file, commonjs, known);
      steps.push({ tool: tool.name, file, exists: Boolean(file) && !isNew, code, note: tool.note });
    }
  }
  return { steps, done };
}

const runners = [
  { tool: 'Nx', check: 'nx inputs', isRoot: dir => existsSync(join(dir, 'nx.json')), own: '{projectRoot}/', workspace: '{workspaceRoot}/',
    code: inputs => `"inputs": ["default", { "env": "BUILD_GATES_TARGET" }${inputs}]`,
    note: 'Add these to each target that builds or tests, or Nx can restore a build for another environment.' },
  { tool: 'Turborepo', check: 'turborepo inputs', file: 'turbo.json', own: '', workspace: '$TURBO_ROOT$/',
    // One that extends another belongs to a package.
    isRoot: dir => existsSync(join(dir, 'turbo.json')) && !/"extends"\s*:/.test(readFileSync(join(dir, 'turbo.json'), 'utf8')),
    code: inputs => `"env": ["BUILD_GATES_TARGET"],\n"inputs": ["$TURBO_DEFAULT$"${inputs}]`,
    note: 'Add these to each task that builds or tests, and write each environment to its own output directory.' },
];

/**
 * The cache inputs for Nx and Turborepo, for each whose workspace the project is
 * in: the config and the local files it imports. `check` is doctor's for the
 * same, and `complete` is false when a file is outside the workspace, where no
 * input can name it.
 */
export function runnerSteps(cwd, configFiles) {
  const path = (from, to) => relative(from, to).split(sep).join('/');
  const isInside = (dir, file) => !/^(?:\.\.\/|\.\.$|[A-Za-z]:|\/)/.test(path(dir, file));
  return runners.flatMap(({ tool, check, file, isRoot, own, workspace, code, note }) => {
    const root = [...upwards(cwd)].find(isRoot);
    if (!root) return [];
    const named = configFiles.filter(item => isInside(root, item));
    // At the root, the inputs are for the projects below, whose own directory is another.
    const inputs = named.map(item => `, ${JSON.stringify(cwd !== root && isInside(cwd, item) ? own + path(cwd, item) : workspace + path(root, item))}`);
    return [{ tool, check, file: file && path(cwd, join(root, file)), exists: true, code: code(inputs.join('')), note,
      complete: named.length === configFiles.length }];
  });
}
