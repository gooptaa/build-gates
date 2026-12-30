// The code in docs/guide/recipes.md, built as a reader would build it: each
// block whose first line is a path comment becomes that file in a consumer app.
// It also checks what the page says about styles and images, which bundlers
// keep even when the code that uses them is removed.
import assert from 'node:assert/strict';
import { mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { spec } from '../hosts.mjs';
import { cleanEnv, createRoot, prepareConsumer, resolutionError, runIn } from '../support.mjs';

const root = await createRoot('recipes');
const run = runIn(root, cleanEnv());
const guide = fileURLToPath(new URL('../../../docs/guide/recipes.md', import.meta.url));
const image = letter => `<svg xmlns="http://www.w3.org/2000/svg"><!--${letter.repeat(9000)}--></svg>`;

// The modules the page's code imports but doesn't show.
const files = {
  'src/features.js': "export const startCheckout = () => console.log('CHECKOUT');\nexport const showDebugPanel = () => console.log('DEBUG_PANEL');\n",
  'src/home.js': "export const page = 'HOME_PAGE';\n",
  'src/reports.js': "import './reports.css';\nimport chart from './chart.svg';\nexport const page = `REPORTS_PAGE ${chart}`;\n",
  'src/reports.css': '.REPORTS_STYLE { color: red }\n',
  'src/chart.svg': image('R'),
  'src/new-theme.css': '.NEW_THEME { color: red }\n',
  'src/ClassicForm.jsx': "export const ClassicForm = () => <form title=\"CLASSIC_FORM\" />;\n",
  'src/NewForm.jsx': "export const NewForm = () => <form title=\"NEW_FORM\" />;\n",
  'src/jsx-runtime.js': 'export const h = (type, props) => (typeof type === \'function\' ? type(props) : { type, props });\n',
  'src/browser.js': "import './theme.js';\nimport { routes } from './routes.js';\nimport { Checkout } from './Checkout.jsx';\n" +
    'globalThis.app = { routes, checkout: Checkout() };\n',
  'index.html': '<script type="module" src="/src/browser.js"></script>\n',
  // What the page says not to do.
  'src/top.js': "import { env } from 'build-gates/compile-time';\nimport './new-theme.css';\nimport chart from './chart.svg';\n" +
    "if (env('qa')) globalThis.chart = chart;\n",
  'src/url.js': "import { env } from 'build-gates/compile-time';\n" +
    "if (env('qa')) globalThis.chart = new URL('./chart.svg', import.meta.url).href;\n",
};

async function prepare() {
  const shown = {};
  for (const [, code] of (await readFile(guide, 'utf8')).matchAll(/^```jsx?\n([\s\S]*?)^```$/gm)) {
    const [, path] = /^\/\/ (\S+\.jsx?)\n/.exec(code) ?? [];
    if (!path) continue;
    assert.ok(!(path in shown) && !(path in files), `${path} is written twice`);
    shown[path] = code;
  }
  assert.deepEqual(Object.keys(shown).sort(), ['build-gates.config.js', 'ordered/build-gates.config.js', 'src/Checkout.jsx',
    'src/app.js', 'src/index.js', 'src/routes.js', 'src/routes.test.js', 'src/theme.js', 'vite.config.js', 'webpack.config.js']);
  await prepareConsumer({
    root, run, example: 'vite', files: [], packages: ['vite', 'vitest', 'webpack', 'webpack-cli'].map(spec),
  });
  // The page leaves JSX settings to the app: no React is installed here.
  const jsx = "esbuild: { jsxFactory: 'h', jsxInject: \"import { h } from '/src/jsx-runtime.js'\" },";
  const oxc = "oxc: { jsx: { runtime: 'classic', pragma: 'h' }, jsxInject: \"import { h } from '/src/jsx-runtime.js'\" },";
  shown['vite.app.config.js'] = "import * as vite from 'vite';\nimport config from './vite.config.js';\n" +
    `export default env => ({ ...config(env), ...(vite.rolldownVersion ? { ${oxc} } : { ${jsx} }) });\n`;
  // The same app with the plugin removed.
  shown['vite.no-plugin.config.js'] = shown['vite.app.config.js'].replace('...config(env),', '');
  shown['ordered/src/index.js'] = "import { env } from 'build-gates/compile-time';\nconsole.log(env('internal') ? 'INTERNAL' : 'PUBLIC');\n";
  for (const [path, text] of Object.entries({ ...files, ...shown })) {
    await mkdir(dirname(join(root, path)), { recursive: true });
    await writeFile(join(root, path), text);
  }
}

const bin = (name, args, options) => run([join(root, 'node_modules', { vite: 'vite/bin/vite.js', vitest: 'vitest/vitest.mjs',
  webpack: 'webpack/bin/webpack.js', 'build-gates': 'build-gates/cli.js' }[name]), ...args], options);

async function output(dir) {
  const names = (await readdir(join(root, dir), { recursive: true, withFileTypes: true })).filter(entry => entry.isFile() && entry.name !== 'build-gates.json');
  return (await Promise.all(names.map(entry => readFile(join(entry.parentPath, entry.name), 'utf8')))).join('\n');
}

async function verifyWebpack() {
  const expected = { dev: ['DEBUG_PANEL'], qa: ['DEBUG_PANEL'], prod: ['CHECKOUT', 'new gate', 'old gate'] };
  for (const [target, lines] of Object.entries(expected)) {
    bin('webpack', [], { env: { BUILD_GATES_TARGET: target } });
    assert.deepEqual(run([join(root, 'dist/main.js')]).stdout.split('\n').filter(Boolean), lines, `webpack ${target}`);
    const code = await output('dist');
    for (const text of ['CHECKOUT', 'DEBUG_PANEL', 'new gate', 'old gate']) {
      assert.equal(code.includes(text), lines.includes(text), `webpack ${target} has ${text}`);
    }
  }
  bin('webpack', ['--output-path', join(root, 'none')], { fails: /BG001/ });
  await rm(join(root, 'dist'), { recursive: true });
  console.log('recipes: webpack with DefinePlugin and env() from one variable agreed for every target, and failed without it');
}

async function verifyVite() {
  for (const target of ['dev', 'qa', 'prod']) {
    bin('vite', ['build', '--config', 'vite.app.config.js', '--mode', target, '--logLevel', 'error']);
    const code = await output('dist');
    const has = Object.fromEntries(['HOME_PAGE', 'REPORTS_PAGE', 'REPORTS_STYLE', 'R'.repeat(50), 'NEW_THEME', 'NEW_FORM', 'CLASSIC_FORM']
      .map(text => [text.slice(0, 13), code.includes(text)]));
    const internal = target !== 'prod';
    const qa = target === 'qa';
    assert.deepEqual(has, { HOME_PAGE: true, REPORTS_PAGE: internal, REPORTS_STYLE: internal, RRRRRRRRRRRRR: internal,
      NEW_THEME: qa, NEW_FORM: qa, CLASSIC_FORM: !qa }, `vite --mode ${target}`);
  }
  await rm(join(root, 'dist'), { recursive: true });
  bin('vite', ['build', '--config', 'vite.app.config.js'], { fails: /BG002/ });
  bin('vite', ['build', '--config', 'vite.no-plugin.config.js', '--mode', 'qa'], { fails: resolutionError });
  console.log('recipes: vite --mode chose the target; the gated page, component, styles and image were only in their targets; a mode that is not an environment, and a build without the plugin, failed');
}

/** The page warns about these. If a bundler starts to drop them, reword it. */
async function verifyKept() {
  for (const [entry, kept] of [['src/top.js', { NEW_THEME: true, image: true }], ['src/url.js', { NEW_THEME: false, image: true }]]) {
    await writeFile(join(root, 'index.html'), `<script type="module" src="/${entry}"></script>\n`);
    bin('vite', ['build', '--mode', 'prod', '--logLevel', 'error']);
    const code = await output('dist');
    assert.deepEqual({ NEW_THEME: code.includes('NEW_THEME'), image: code.includes('R'.repeat(50)) }, kept, entry);
  }
  console.log('recipes: vite kept a stylesheet and an image that a removed branch used, as the page warns');
}

async function verifyTests() {
  const { output: text } = bin('build-gates', ['test', '--all-targets', '--', process.execPath, 'node_modules/vitest/vitest.mjs', 'run']);
  assert.equal([...text.matchAll(/Tests\s+(.*)/g)].map(([, counts]) => counts.replace(/\u001b\[\d+m/g, '').trim()).join('; '),
    '1 passed | 1 skipped (2); 1 passed | 1 skipped (2); 2 passed (2)');
  bin('build-gates', ['validate', 'ordered/src', '--all-targets', '--config', 'ordered/build-gates.config.js']);
  console.log('recipes: the test file passed for every target, and describe.runIf ran only in prod');
}

try {
  await prepare();
  await verifyWebpack();
  await verifyVite();
  await verifyKept();
  await verifyTests();
} finally {
  await rm(root, { recursive: true, force: true });
}
