// Build the documentation site from docs/guide into site/dist (issue #205).
//
//   npm ci && npm run build            in the repository root
//   npm ci && npm run build            in site/
//   npm run dev                        rebuilds and serves on http://localhost:4173
//
// Fails when a page of the guide has no place in the sidebar, or a link leads nowhere.
// The home page shows what Rollup really makes of its example with the plugin.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { cp, mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, extname, join, posix } from 'node:path';
import { fileURLToPath } from 'node:url';

import hljs from 'highlight.js/lib/common';
import { Marked } from 'marked';

import { codes as diagnostics } from '../packages/core/src/diagnostics.js';
import { sections } from './pages.js';

const site = fileURLToPath(new URL('./', import.meta.url));
const repo = join(site, '..');
const guide = join(repo, 'docs/guide');
const dist = join(site, 'dist');
const github = 'https://github.com/gooptaa/build-gates';
const address = 'https://gooptaa.github.io/build-gates/';

const escape = text => text.replace(/[&<>"]/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[char]);
const highlight = (code, lang) => (hljs.getLanguage(lang) ? hljs.highlight(code, { language: lang }).value : escape(code));

/** GitHub's anchor for a heading, so that a link works there and here. */
function slugger() {
  const seen = new Map();
  return text => {
    const slug = text.toLowerCase().replace(/[^\p{L}\p{N}\p{M}_ -]/gu, '').replaceAll(' ', '-');
    const count = seen.get(slug) ?? 0;
    seen.set(slug, count + 1);
    return count === 0 ? slug : `${slug}-${count}`;
  };
}
const plain = tokens => tokens.map(token => (token.tokens ? plain(token.tokens) : token.text ?? '')).join('');

/** Where a link in docs/guide leads on the site: a page, or a file on GitHub. */
function resolve(href, name) {
  if (/^[a-z]+:/.test(href)) return href;
  const [path, anchor] = href.split('#');
  const hash = anchor ? `#${anchor}` : '';
  if (path === '') return hash;
  const target = posix.join('docs/guide', path);
  assert.ok(existsSync(join(repo, target)), `${name}.md links to ${href}, which isn't there`);
  const page = /^docs\/guide\/([^/]+)\.md$/.exec(target)?.[1];
  return page ? `${page}.html${hash}` : `${github}/${extname(target) ? 'blob' : 'tree'}/main/${target.replace(/\/$/, '')}${hash}`;
}

function render(markdown, name) {
  const slug = slugger();
  const headings = [];
  const codes = [];
  const marked = new Marked({
    renderer: {
      heading({ tokens, depth }) {
        const text = plain(tokens);
        const id = slug(text);
        headings.push({ id, text, depth });
        const label = this.parser.parseInline(tokens);
        return depth === 1 ? `<h1>${label}</h1>\n` : `<h${depth} id="${id}">${label} <a class="anchor" href="#${id}" aria-label="Link to this section">#</a></h${depth}>\n`;
      },
      code({ text, lang }) {
        return `<div class="code"><pre tabindex="0"><code>${highlight(text, lang ?? '')}</code></pre></div>\n`;
      },
      link({ href, tokens }) {
        return `<a href="${escape(resolve(href, name))}">${this.parser.parseInline(tokens)}</a>`;
      },
      table(token) {
        // An error's row can be linked to by its code, as each message does.
        const code = cells => /^BG\d{3}$/.exec(plain(cells[0].tokens))?.[0];
        for (const cells of token.rows) if (code(cells)) codes.push({ code: code(cells), text: cells.map(cell => plain(cell.tokens)).join(' ') });
        const row = (cells, tag) => `<tr${tag === 'td' && code(cells) ? ` id="${code(cells).toLowerCase()}"` : ''}>${cells.map(cell => `<${tag}>${this.parser.parseInline(cell.tokens)}</${tag}>`).join('')}</tr>`;
        return `<div class="table" tabindex="0" role="region" aria-label="Table"><table><thead>${row(token.header, 'th')}</thead><tbody>${token.rows.map(cells => row(cells, 'td')).join('')}</tbody></table></div>\n`;
      },
    },
  });
  return { html: marked.parse(markdown), headings, codes };
}

const icon = `data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><path d="M5 28V6h5v22zM22 28V6h5v22z" fill="#0f766e"/><path d="M10 12h12v4H10z" fill="#f59e0b"/></svg>')}`;

function layout({ title, description, body, name, toc = '' }) {
  const nav = sections.map(([label, pages]) => `<p>${label}</p><ul>${pages.map(([page, text]) =>
    `<li><a href="${page}.html"${page === name ? ' aria-current="page"' : ''}>${escape(text)}</a></li>`).join('')}</ul>`).join('');
  // The 404 page is served at any address, so its links can't be relative.
  const base = name === '404' ? `<base href="${new URL(address).pathname}">` : '';
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
${base}<title>${escape(title)}</title>
<meta name="description" content="${escape(description)}">
<meta property="og:title" content="${escape(title)}">
<meta property="og:description" content="${escape(description)}">
<meta property="og:type" content="website">
<link rel="icon" href="${icon}">
${name === '404' ? '' : `<link rel="canonical" href="${address}${name === 'index' ? '' : `${name}.html`}">\n`}<script>document.documentElement.dataset.theme = localStorage.getItem('theme') ?? (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');</script>
<link rel="stylesheet" href="style.css">
<script type="module" src="client.js"></script>
</head>
<body class="${name === 'index' ? 'home' : 'doc'}">
<a class="skip" href="${name === '404' ? '404.html' : ''}#main">Skip to content</a>
<header>
<button id="menu" aria-expanded="false" aria-controls="nav">Menu</button>
<a class="brand" href="${name === 'index' ? '#main' : 'index.html'}">Build Gates</a>
<div class="search"><input id="search" type="search" placeholder="Search the docs" aria-label="Search the docs" autocomplete="off"><ol id="results" hidden></ol></div>
<a class="top" href="setup.html">Docs</a>
<a class="top" href="${github}">GitHub</a>
<button id="theme" aria-label="Switch between light and dark">◐</button>
</header>
<div class="columns">
<nav id="nav" aria-label="Documentation">${nav}</nav>
<main id="main">${body}</main>
${toc}
</div>
</body>
</html>
`;
}

/** What a build for each environment makes of the home page's example. */
async function outputs(files) {
  const require = createRequire(join(repo, 'package.json'));
  const { rollup } = await import(require.resolve('rollup').replace(/dist[\\/]rollup\.js$/, 'dist/es/rollup.js'));
  const { buildGates } = await import(join(repo, 'packages/build-gates/rollup.js'));
  const root = await mkdtemp(join(site, '.example-'));
  try {
    await mkdir(join(root, 'node_modules'));
    await symlink(join(repo, 'packages/build-gates'), join(root, 'node_modules/build-gates'), 'junction');
    for (const [name, text] of Object.entries(files)) await writeFile(join(root, name), text);
    const result = {};
    for (const target of ['qa', 'prod']) {
      const bundle = await rollup({ input: join(root, 'main.js'), plugins: [buildGates({ target, config: join(root, 'build-gates.config.js') })] });
      result[target] = (await bundle.generate({ format: 'es' })).output[0].code.trim();
      await bundle.close();
    }
    return result;
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

const example = {
  'main.js': `import { env } from 'build-gates/compile-time';
import { showDebugPanel } from './debug-panel.js';

document.title = 'Shop';

if (env('qa')) {
  showDebugPanel();
}
`,
  'debug-panel.js': `export function showDebugPanel() {
  document.body.append('Debug panel');
}
`,
  'build-gates.config.js': `export default { environments: ['qa', 'prod'] };\n`,
};

async function home() {
  const { qa, prod } = await outputs(example);
  assert.match(qa, /Debug panel/);
  assert.doesNotMatch(prod, /[Dd]ebug/);
  const pane = (label, note, code) => `<figure><figcaption><b>${label}</b> ${note}</figcaption><div class="code"><pre tabindex="0"><code>${highlight(code, 'js')}</code></pre></div></figure>`;
  const readme = await readFile(join(repo, 'README.md'), 'utf8');
  const table = /^\| \| `define`[\s\S]*?(?=\n\n)/m.exec(readme)?.[0];
  assert.ok(table, "the README's comparison isn't there");
  return `<section class="hero">
<h1>Ship each environment only its own code.</h1>
<p class="lead">Gate code with <code>env('qa')</code>. Every build compiles it to <code>true</code> or <code>false</code>, and your bundler removes what can't run. When that can't be promised, the build fails.</p>
<p class="actions"><a class="button" href="setup.html">Get started</a> <code class="install">npm install --save-dev build-gates@beta</code></p>
</section>
<section class="gate" aria-label="One source, two builds">
${pane('src/main.js', 'what you write', example['main.js'])}
<div class="outputs">
${pane('qa', 'what the build ships', qa)}
${pane('prod', 'what the build ships', prod)}
</div>
</section>
<section>
<h2>What happens when something is wrong</h2>
<p>A bundler's <code>define</code> option can remove code too. It can't tell you when it didn't.</p>
${render(table, 'index').html}
</section>
<section class="next">
<h2>Where to go next</h2>
<ul>
<li><a href="setup.html">Setup</a> for Vite, Webpack, Rspack, Rollup, esbuild, Next.js, Vitest and Jest.</li>
<li><a href="choosing.html">When to use it</a>, and when runtime feature flags fit better.</li>
<li><a href="recipes.html">Recipes</a> for a route, a component, a stylesheet and tests, and for moving from <code>DefinePlugin</code>.</li>
<li><a href="agents.html">Instructions for coding agents</a>, to paste into your project.</li>
<li><a href="guarantees.html">Guarantees</a>: what it promises, and what it needs from your setup.</li>
</ul>
<p>Build Gates is in beta. The API may change before 1.0.0. See the <a href="${github}/blob/main/CHANGELOG.md">changelog</a>.</p>
</section>`;
}

async function build() {
  const names = (await readdir(guide)).filter(file => file.endsWith('.md')).map(file => file.slice(0, -3));
  const order = sections.flatMap(([, pages]) => pages);
  assert.deepEqual(order.map(([name]) => name).sort(), names.sort(), 'site/pages.js and docs/guide have different pages');

  // The site describes main. Say so on each page that the changelog's next release links to.
  const changelog = await readFile(join(repo, 'CHANGELOG.md'), 'utf8');
  const unreleased = /^## Unreleased\n([\s\S]*?)(?=^## )/m.exec(changelog)?.[1] ?? '';
  const ahead = new Set([...unreleased.matchAll(/docs\/guide\/([\w-]+)\.md/g)].map(([, name]) => name));

  await rm(dist, { recursive: true, force: true });
  await mkdir(dist);
  const search = [];
  const ids = new Map([['index', new Set()]]);
  const htmlByName = new Map();
  const texts = [];
  for (const [index, [name, label]] of order.entries()) {
    const markdown = await readFile(join(guide, `${name}.md`), 'utf8');
    const { html, headings, codes } = render(markdown, name);
    const title = headings[0].text;
    const description = plain(new Marked().lexer(markdown).find(({ type }) => type === 'paragraph')?.tokens ?? []).replace(/\s+/g, ' ').slice(0, 200) || title;
    ids.set(name, new Set([...headings.map(({ id }) => id), ...codes.map(({ code }) => code.toLowerCase())]));
    for (const { code, text } of codes) search.push({ page: label, title: code, url: `${name}.html#${code.toLowerCase()}`, text });
    if (name === 'errors') assert.deepEqual(codes.map(({ code }) => code).sort(), Object.values(diagnostics).sort(), 'docs/guide/errors.md and the codes differ');
    // A section's text is what's between its heading and the next.
    const strip = text => text.replace(/<[^>]*>/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim();
    html.split(/(?=<h[1-6][ >])/).filter(part => part.trim()).forEach((part, at) => {
      const heading = headings[at];
      search.push({ page: label, title: heading.text, url: `${name}.html${heading.depth === 1 ? '' : `#${heading.id}`}`, text: strip(part.replace(/^<h\d[\s\S]*?<\/h\d>/, '')) });
    });
    const inner = headings.filter(({ depth }) => depth === 2 || depth === 3);
    const toc = inner.length < 2 ? '' : `<aside aria-label="On this page"><p>On this page</p><ul>${inner.map(({ id, text, depth }) => `<li class="d${depth}"><a href="#${id}">${escape(text)}</a></li>`).join('')}</ul></aside>`;
    const near = (at, rel) => (order[at] ? `<a rel="${rel}" href="${order[at][0]}.html"><small>${rel === 'prev' ? 'Previous' : 'Next'}</small>${escape(order[at][1])}</a>` : '<span></span>');
    const note = ahead.has(name) ? `<p class="ahead">Some of this page is newer than the latest release. <a href="${github}/blob/main/CHANGELOG.md#unreleased">See what isn’t released yet</a>.</p>` : '';
    const body = `${note}<article>${html}</article><footer><div class="pager">${near(index - 1, 'prev')}${near(index + 1, 'next')}</div><p>This page describes <code>main</code>, which can be ahead of the latest release. <a href="${github}/edit/main/docs/guide/${name}.md">Edit this page</a> · <a href="${name}.md">Markdown</a></p></footer>`;
    htmlByName.set(name, layout({ title: `${title} | Build Gates`, description, body, name, toc }));
    await writeFile(join(dist, `${name}.md`), markdown);
    texts.push({ name, label, description, markdown });
  }
  htmlByName.set('index', layout({ title: 'Build Gates: ship each environment only its own code', description: 'Compile-time environment gates for JavaScript and TypeScript. When a build can’t remove another environment’s code, it fails.', body: await home(), name: 'index' }));
  htmlByName.set('404', layout({ title: 'Page not found | Build Gates', description: 'Page not found', body: '<h1>There is no page here</h1><p>Search above, or start with <a href="setup.html">setup</a>.</p>', name: '404' }));

  const problems = [];
  for (const [name, html] of htmlByName) {
    for (const [, href] of html.matchAll(/ href="([^"]*)"/g)) {
      const match = /^(?:([\w-]+)\.html)?(?:#(.+))?$/.exec(href);
      if (!match || (!match[1] && (!match[2] || name === '404'))) continue;
      const anchors = ids.get(match[1] ?? name);
      if (!anchors && match[1] !== '404') problems.push(`${name}: ${href}`);
      else if (match[2] && match[2] !== 'main' && !anchors.has(match[2])) problems.push(`${name}: ${href}`);
    }
    await writeFile(join(dist, `${name}.html`), html);
  }
  assert.deepEqual(problems, [], `links that lead nowhere:\n${problems.join('\n')}`);

  // For language models: https://llmstxt.org
  const intro = '# Build Gates\n\n> Compile-time environment gates for JavaScript and TypeScript. `env(\'qa\')` compiles to true or false for one target per build, and a build without the plugin, a target or a known name fails.\n';
  await writeFile(join(dist, 'llms.txt'), `${intro}\n${sections.map(([label, pages]) => `## ${label}\n\n${pages.map(([name]) => {
    const text = texts.find(entry => entry.name === name);
    return `- [${text.label}](${address}${name}.md): ${text.description}`;
  }).join('\n')}`).join('\n\n')}\n`);
  await writeFile(join(dist, 'llms-full.txt'), `${intro}\n${texts.map(({ markdown }) => markdown).join('\n\n')}`);
  await writeFile(join(dist, 'search.json'), JSON.stringify(search));
  await writeFile(join(dist, 'sitemap.txt'), `${[address, ...order.map(([name]) => `${address}${name}.html`)].join('\n')}\n`);
  for (const file of ['style.css', 'client.js']) await cp(join(site, file), join(dist, file));
  console.log(`site: ${htmlByName.size} pages, ${search.length} sections to search`);
}

await build();
if (process.argv.includes('--serve')) {
  const types = { '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript', '.json': 'application/json' };
  createServer(async (request, response) => {
    const path = new URL(request.url, 'http://localhost').pathname.replace(/^\/build-gates/, '');
    const file = join(dist, posix.normalize(path === '/' || path === '' ? '/index.html' : path));
    const found = file.startsWith(dirname(join(dist, 'x'))) && existsSync(file);
    response.writeHead(found ? 200 : 404, { 'content-type': `${types[found ? extname(file) : '.html'] ?? 'text/plain'}; charset=utf-8` });
    response.end(await readFile(found ? file : join(dist, '404.html')));
  }).listen(4173, '127.0.0.1', () => console.log('http://localhost:4173'));
}
