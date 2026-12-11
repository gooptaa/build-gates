// Install a host set from fixtures/consumer/hosts.mjs into the workspace,
// without changing package.json or the lockfile: `node scripts/install-hosts.mjs oldest`.
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const name = process.argv[2] ?? 'newest';
process.env.BUILD_GATES_HOSTS = name;
const { workspaceHostNames: hostNames, hosts, assertHostVersions, releaseAgeArg } = await import('../fixtures/consumer/hosts.mjs');
const repo = fileURLToPath(new URL('../', import.meta.url));

const npm = process.env.npm_execpath;
const [command, prefix] = npm ? [process.execPath, [npm]] : ['npm', []];
// Each host's oldest version is tested on its own, but they share one
// workspace, where their optional peers can disagree: Vite 8.0.0 names
// esbuild ^0.27.0. Skip peer resolution for this install only.
const result = spawnSync(command, [...prefix, 'install', '--no-save', '--legacy-peer-deps', '--ignore-scripts', '--no-audit', '--no-fund', releaseAgeArg,
  ...hostNames.map(host => `${host}@${hosts[host]}`)], { cwd: repo, stdio: 'inherit' });
if (result.status !== 0) process.exit(result.status ?? 1);
assertHostVersions(hostNames, repo);
console.log(`Installed the ${name} hosts: ${hostNames.map(host => `${host}@${hosts[host]}`).join(', ')}`);
