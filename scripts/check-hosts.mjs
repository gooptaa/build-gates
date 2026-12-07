// The first step of npm test: fail unless the workspace has the selected host
// set installed, so a run is never labeled with versions it did not use.
import { fileURLToPath } from 'node:url';

import { assertHostVersions, hostSetName, hosts, workspaceHostNames } from '../fixtures/consumer/hosts.mjs';

assertHostVersions(workspaceHostNames, fileURLToPath(new URL('../', import.meta.url)));
console.log(`Hosts (${hostSetName}): ${workspaceHostNames.map(name => `${name}@${hosts[name]}`).join(', ')}; Node ${process.version}; the ESLint check installs eslint@${hosts.eslint}`);
