// The first step of npm test: fail unless the workspace has the selected host
// set installed, so a run is never labeled with versions it did not use, and
// unless CI runs every suite on Windows and macOS too.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { assertHostVersions, hostSetName, hosts, workspaceHostNames } from '../fixtures/consumer/hosts.mjs';

assertHostVersions(workspaceHostNames, fileURLToPath(new URL('../', import.meta.url)));
console.log(`Hosts (${hostSetName}): ${workspaceHostNames.map(name => `${name}@${hosts[name]}`).join(', ')}; Node ${process.version}; the ESLint check installs eslint@${hosts.eslint}`);

const read = path => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
const suites = [...JSON.parse(read('package.json')).scripts.test.matchAll(/npm run test:([\w-]+)/g)].map(([, name]) => name);
const listed = /^ {8}suites:\r?\n((?: {10}- .*\r?\n)+)/m.exec(read('.github/workflows/ci.yml'))[1].replaceAll(' - ', ' ').trim().split(/\s+/);
assert.deepEqual(suites.filter(name => !listed.includes(name)), [], "suites of npm test that CI's systems job doesn't run");
