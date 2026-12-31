// Next.js with --webpack (issue #152), with the config in docs/guide/nextjs.md:
// env() in each place that Next.js runs code, for two environments, built and
// served. Next.js also keeps data in its cache, which a build for another
// environment can reuse, so the config gives each one a directory of its own.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { cp, mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

import { hostSetName, toolSpec } from '../hosts.mjs';
import { cleanEnv, createRoot, installedBin, prepareConsumer, removeRoot, repo, resolutionError, runIn } from '../support.mjs';

const root = await createRoot('next');
const env = { ...cleanEnv(), NO_COLOR: '1', NEXT_TELEMETRY_DISABLED: '1' };
const run = runIn(root, env);
const { devDependencies: versions } = JSON.parse(await readFile(new URL('package.json', import.meta.url), 'utf8'));
const guide = await readFile(fileURLToPath(new URL('../../../docs/guide/nextjs.md', import.meta.url)), 'utf8');
const [, config] = /^```js\n(\/\/ next\.config\.mjs\n[\s\S]*?)^```$/m.exec(guide);
const next = join(root, 'node_modules/next/dist/bin/next');

const gates = "import { env } from 'build-gates/compile-time';\n";
const pick = place => `env('qa') ? '${place}_QA' : '${place}_PROD'`;
const places = ['SERVER', 'SHARED', 'CLIENT', 'ROUTE', 'EDGE', 'PROXY', 'PAGES', 'DATA'];
const files = {
  'build-gates.config.mjs': "export default { environments: ['qa', 'prod'] };\n",
  'lib/shared.ts': `${gates}export const shared = ${pick('SHARED')};\n`,
  // Too large to be inlined into the callback, whose text is the cache's key.
  'lib/data.ts': `${gates}const rows = ['a', 'b', 'c'];\nexport async function data() {\n  const names: string[] = [];\n` +
    `  for (const row of rows) { if (row !== 'b') names.push(row); }\n  await Promise.resolve();\n  return \`\${${pick('DATA')}}_\${names.join('')}\`;\n}\n`,
  'app/layout.tsx': "import type { ReactNode } from 'react';\nexport default function Layout({ children }: { children: ReactNode }) { return <html><body>{children}</body></html>; }\n",
  'app/page.tsx': `${gates}import { shared } from '../lib/shared';\nimport { Button } from './button';\n` +
    `export default function Page() { return <main>{${pick('SERVER')}} {shared} <Button /></main>; }\n`,
  'app/button.tsx': `'use client';\n${gates}import { useState } from 'react';\n` +
    `export function Button() { const [n, set] = useState(0); return <button onClick={() => set(n + 1)}>{${pick('CLIENT')}} {n}</button>; }\n`,
  'app/api/route.ts': `${gates}export const dynamic = 'force-dynamic';\nexport function GET() { return Response.json({ value: ${pick('ROUTE')} }); }\n`,
  'app/edge/page.tsx': `${gates}export const runtime = 'edge';\nexport default function Page() { return <p>{${pick('EDGE')}}</p>; }\n`,
  'app/cached/page.tsx': "import { unstable_cache } from 'next/cache';\nimport { data } from '../../lib/data';\n" +
    "const cached = unstable_cache(() => data(), ['data']);\nexport default async function Page() { return <p>{await cached()}</p>; }\n",
  // A second use keeps the function in a module of its own.
  'app/plain/page.tsx': "import { data } from '../../lib/data';\nexport default async function Page() { return <p>{await data()}</p>; }\n",
  'pages/old.tsx': `${gates}export default function Old() { return <p>{${pick('PAGES')}}</p>; }\n`,
  'proxy.ts': `${gates}import { NextResponse } from 'next/server';\n` +
    `export function proxy() { const response = NextResponse.next(); response.headers.set('x-gate', ${pick('PROXY')}); return response; }\n`,
};

const build = (target, { args = ['--webpack'], fails } = {}) =>
  run([next, 'build', ...args], { env: { BUILD_GATES_TARGET: target }, fails }).output;
const found = text => [...new Set(text.match(new RegExp(`(?:${places.join('|')})_(?:QA|PROD)`, 'g')))].sort();
const cachedData = async dir => found(await readFile(join(root, dir, 'server/app/cached.html'), 'utf8'));

/** The code and pages of a build, without its cache and its source maps, which have the source. */
async function outputOf(dir) {
  const entries = await readdir(join(root, dir), { recursive: true, withFileTypes: true });
  const names = entries.filter(entry => entry.isFile()).map(entry => join(entry.parentPath, entry.name))
    .filter(file => !file.startsWith(join(root, dir, 'cache')));
  const texts = await Promise.all(names.filter(file => /\.(?:[cm]?js|html|rsc|body)$/.test(file)).map(file => readFile(file, 'utf8')));
  return { text: texts.join('\n'), manifests: names.filter(file => file.endsWith('build-gates.json')) };
}

/** Run a Next.js server while `use` runs, with a function to fetch a path from it. */
async function serve(args, target, use) {
  const child = spawn(process.execPath, [next, ...args, '--port', '0', '--hostname', '127.0.0.1'],
    { cwd: root, env: { ...env, BUILD_GATES_TARGET: target }, detached: process.platform !== 'win32', stdio: ['ignore', 'pipe', 'pipe'] });
  let log = '';
  for (const stream of [child.stdout, child.stderr]) stream.on('data', data => { log += data; });
  const exited = new Promise(resolve => { child.on('exit', resolve); });
  try {
    let url;
    for (let i = 0; !url && i < 300; i++) {
      await sleep(100);
      [url] = /http:\/\/127\.0\.0\.1:[1-9]\d*/.exec(log) ?? [];
    }
    assert.ok(url, `next ${args[0]} did not start:\n${log}`);
    const get = async path => {
      const response = await fetch(url + path, { signal: AbortSignal.timeout(30_000) });
      return { status: response.status, values: found(`${response.headers.get('x-gate')} ${await response.text()}`) };
    };
    return await use(get, () => log);
  } finally {
    // The server is a child of this process.
    if (child.exitCode === null) process.kill(process.platform === 'win32' ? child.pid : -child.pid, 'SIGTERM');
    await exited;
  }
}

async function verifyBuilds() {
  for (const [target, own, other] of [['qa', '_QA', '_PROD'], ['prod', '_PROD', '_QA']]) {
    build(target);
    const { text, manifests } = await outputOf(`.next/${target}`);
    assert.deepEqual(found(text), places.map(place => place + own).sort(), target);
    assert.ok(!text.includes('build-gates/compile-time'));
    // One for each of the compilers Next.js runs: the browser's, Node's and the edge's.
    assert.equal(manifests.length, 3, manifests.join('\n'));
    for (const manifest of manifests) assert.equal(JSON.parse(await readFile(manifest, 'utf8')).target, target);
    const scanned = run([installedBin(root), 'scan', '--allow-map-sources', '--target', target, `.next/${target}`]).output;
    assert.match(scanned, new RegExp(`Every Build Gates stamp is "${target}"'s`));
    await serve(['start'], target, async get => {
      for (const [path, expected] of Object.entries({
        '/': ['CLIENT', 'SERVER', 'SHARED'], '/api': ['ROUTE'], '/edge': ['EDGE'], '/old': ['PAGES'], '/cached': ['DATA'],
      })) {
        assert.deepEqual(await get(path), { status: 200, values: [...expected, 'PROXY'].map(place => place + own).sort() }, `${target} ${path} (${other})`);
      }
    });
  }
  console.log(`next ${versions.next}: --webpack built and served two environments, one after the other: server and client components, a route, an edge page, the pages directory, the proxy, and cached data`);
}

async function verifyFailures() {
  build('', { fails: /BG001/ });
  const plain = config.replace(/^import .*\n/gm, '').replace(/^ {2}webpack\([\s\S]*?^ {2}\},\n/m, '');
  assert.ok(!plain.includes('BuildGates') && plain !== config, plain);
  build('qa', { args: [], fails: /Turbopack/ });
  await writeFile(join(root, 'next.config.mjs'), plain);
  // Without a webpack setting, Next.js builds in a child process. On Windows, the error it printed is lost.
  build('qa', { fails: process.platform === 'win32' ? /Failed to compile[\s\S]*because of webpack errors/ : resolutionError });
  build('qa', { args: [], fails: resolutionError });
  console.log(`next ${versions.next}: no target, no plugin, and Turbopack, with and without the webpack setting, failed`);

  // Why each environment has its own directory. If this stops failing, Next.js
  // has changed what it reuses, and the guide can say less.
  await writeFile(join(root, 'next.config.mjs'), config.replace(/^ {2}distDir: .*\n/m, ''));
  build('qa');
  assert.deepEqual(await cachedData('.next'), ['DATA_QA']);
  build('prod');
  assert.deepEqual(await cachedData('.next'), ['DATA_QA'], 'a prod build in the same directory no longer reuses the data of qa');
  console.log(`next ${versions.next}: in one shared directory, a prod build reused data that qa code computed, as the guide warns`);
  await writeFile(join(root, 'next.config.mjs'), config);
}

/** examples/nextjs, as it is. */
async function verifyExample() {
  const cwd = join(root, 'example');
  await cp(join(repo, 'examples/nextjs'), cwd, { recursive: true, filter: path => !/[\\/](?:node_modules|\.next)$/.test(path) });
  assert.ok(config.endsWith(await readFile(join(cwd, 'next.config.mjs'), 'utf8')), 'examples/nextjs has another config than the guide');
  for (const [target, text, other] of [['qa', 'New checkout', 'Classic checkout'], ['prod', 'Classic checkout', 'New checkout']]) {
    runIn(cwd, env)([next, 'build', '--webpack'], { env: { BUILD_GATES_TARGET: target } });
    const { text: output } = await outputOf(join('example/.next', target));
    assert.ok(output.includes(text) && !output.includes(other), `examples/nextjs, ${target}`);
  }
  console.log(`next ${versions.next}: examples/nextjs ships one checkout to each environment`);
}

async function verifyDev() {
  const until = async (get, accept) => {
    let last;
    for (let i = 0; i < 120; i++) {
      last = await get('/');
      if (accept(last)) return;
      await sleep(250);
    }
    assert.fail(`timed out: ${JSON.stringify(last)}`);
  };
  await serve(['dev', '--webpack'], 'qa', async (get, log) => {
    await until(get, ({ values }) => values.includes('SERVER_QA') && values.includes('PROXY_QA'));
    await writeFile(join(root, 'app/page.tsx'), files['app/page.tsx'].replace("env('qa')", "env('prod')"));
    await until(get, ({ values }) => values.includes('SERVER_PROD') && values.includes('SHARED_QA'));
    await writeFile(join(root, 'build-gates.config.mjs'), "export default { environments: ['prod'] };\n");
    await until(get, ({ status }) => status === 500);
    assert.match(log(), /BG002/);
    await writeFile(join(root, 'build-gates.config.mjs'), files['build-gates.config.mjs']);
    await until(get, ({ status }) => status === 200);
  });
  console.log(`next ${versions.next}: next dev --webpack compiled edits, showed a config error, and recovered`);
}

try {
  // Next.js brings its own Webpack, so the oldest hosts would change nothing.
  if (hostSetName === 'newest') {
    await prepareConsumer({
      root, run, example: 'vite', files: [],
      pinned: [...Object.entries(versions).map(([name, version]) => `${name}@${version}`), toolSpec('typescript'), '@types/react@19', '@types/node@24'],
    });
    for (const [path, text] of Object.entries({ ...files, 'next.config.mjs': config })) {
      await mkdir(dirname(join(root, path)), { recursive: true });
      await writeFile(join(root, path), text);
    }
    await verifyExample();
    await verifyBuilds();
    await verifyDev();
    await verifyFailures();
  } else {
    console.log(`next ${versions.next}: skipped with the ${hostSetName} hosts; it runs with the newest`);
  }
} finally {
  await removeRoot(root);
}
