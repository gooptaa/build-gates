// The first step of npm test: fail unless the workspace has the selected host
// set installed, so a run is never labeled with versions it did not use.
import { fileURLToPath } from 'node:url';

import { assertHostVersions, hostNames, hostSetName, hosts } from '../fixtures/consumer/hosts.mjs';

assertHostVersions(hostNames, fileURLToPath(new URL('../', import.meta.url)));
console.log(`Hosts (${hostSetName}): ${hostNames.map(name => `${name}@${hosts[name]}`).join(', ')}; Node ${process.version}`);
