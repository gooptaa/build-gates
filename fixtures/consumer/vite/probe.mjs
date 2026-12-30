// Temporary (#150): many config edits against the dev server, with the watcher's events.
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { readFileSync, writeFileSync } from 'node:fs';
import { importHost, spec } from '../hosts.mjs';
import { cleanEnv, createRoot, groupConfig, groupsModule, importingGroupConfig, prepareConsumer, removeRoot, runIn } from '../support.mjs';

const root = await createRoot('probe');
await prepareConsumer({ root, run: runIn(root, cleanEnv()), example: 'vite', files: ['src', 'index.html', 'build-gates.config.js', 'vite.config.js'], packages: [spec('vite')] });
if (process.env.PROBE_OLD) {
  const file = join(root, 'node_modules/build-gates/vite.js'); const text = readFileSync(file, 'utf8');
  const old = text.replace('.some(input => resolve(input) === resolve(file))', '.includes(file)');
  if (old === text) throw new Error('nothing to undo'); writeFileSync(file, old);
}
const { createServer } = await importHost('vite', root);
const config = join(root, 'build-gates.config.js'); const groups = join(root, 'groups.js');
process.env.BUILD_GATES_TARGET = 'E3';
const groupName = 'NEW';
await writeFile(join(root, 'src/checkout.js'), `import { env } from 'build-gates/compile-time';\nexport const on = env('${groupName}') ? 'ON' : 'OFF';\n`);
await writeFile(config, groupConfig(['E3']));
const server = await createServer({ root, configFile: join(root, 'vite.config.js'), logLevel: 'silent', server: { host: '127.0.0.1', port: 0, ws: false } });
await server.listen();
const log = []; const start = Date.now(); const at = () => Date.now() - start;
server.watcher.on('all', (event, file) => log.push(`${at()} ${event} ${file.slice(root.length)}`));
const url = `http://127.0.0.1:${server.httpServer.address().port}/src/checkout.js`;
const get = async () => /\(?(true|false)\)? \?/.exec(await (await fetch(url)).text())?.[1];
let misses = 0; let slowest = 0; const N = 150;
console.log('first', await get(), 'group', groupName);
for (let i = 0; i < N && Date.now() - start < 240_000; i++) {
  const on = i % 2 === 0 ? false : true; const members = [on ? 'E3' : 'E2']; const imported = i % 3 === 2; const from = log.length;
  await new Promise(done => setTimeout(done, [0, 5, 20, 45, 60, 120][i % 6]));
  if (imported) await writeFile(groups, groupsModule(members));
  await writeFile(config, imported ? importingGroupConfig() : groupConfig(members));
  const wrote = at(); let ok = false;
  while (at() - wrote < 5000) { if (await get() === String(on)) { ok = true; break; } await new Promise(done => setTimeout(done, 20)); }
  slowest = Math.max(slowest, ok ? at() - wrote : 0);
  if (!ok) { misses++; if (misses < 6) console.log(`MISS ${i} imported=${imported} wrote=${wrote}\n  ${log.slice(Math.max(0, from - 4)).join('\n  ')}`); await writeFile(config, `${groupConfig(members)}\n// ${i}\n`); await new Promise(done => setTimeout(done, 1500)); }
}
console.log(`probe: ${misses} misses, slowest ${slowest} ms, node ${process.version}`);
await server.close(); await removeRoot(root); process.exit(0);
