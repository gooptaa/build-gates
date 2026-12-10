// Fail on a known vulnerability in any dependency (issue #27): the
// workspace's lockfile, dev dependencies included, and what a consumer gets
// by installing the build-gates tarball (BUILD_GATES_PACKAGE in the release
// workflow, else the workspace packed). Advisories with no fix yet can be
// accepted in audit-allowlist.json, each with a reason; an entry that no
// longer matches an advisory fails, so the list cannot go stale. Also checks
// the registry signatures of the installed packages.
//
//   npm run test:audit
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFile, rm, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

import { cleanEnv, createRoot, packageTarball, runIn } from '../fixtures/consumer/support.mjs';

const repo = fileURLToPath(new URL('../', import.meta.url));
const npm = process.env.npm_execpath;
assert.ok(npm, 'Run this check through npm run');

const allowlist = JSON.parse(await readFile(new URL('./audit-allowlist.json', import.meta.url), 'utf8'));
for (const entry of allowlist) {
  assert.match(entry.advisory ?? '', /^GHSA(-[23456789cfghjmpqrvwx]{4}){3}$/, `allowlist entry without a GHSA id: ${JSON.stringify(entry)}`);
  assert.ok(entry.reason?.trim(), `allowlist entry ${entry.advisory} has no reason`);
}

/** Every advisory `npm audit` reports in `cwd`, as { advisory, package, severity, title }. */
function audit(cwd, args = []) {
  const result = spawnSync(process.execPath, [npm, 'audit', '--json', ...args], { cwd, encoding: 'utf8' });
  let report;
  try {
    report = JSON.parse(result.stdout);
  } catch {
    assert.fail(`npm audit in ${cwd} did not report JSON:\n${result.stdout}${result.stderr}`);
  }
  assert.ok(!report.error, `npm audit in ${cwd} failed: ${JSON.stringify(report.error)}`);
  const found = new Map();
  for (const [name, { via }] of Object.entries(report.vulnerabilities ?? {})) {
    for (const item of via) {
      if (typeof item !== 'object') continue;
      const advisory = item.url.split('/').at(-1);
      found.set(`${advisory} ${name}`, { advisory, package: name, severity: item.severity, title: item.title });
    }
  }
  return [...found.values()];
}

const allowed = new Set(allowlist.map(({ advisory }) => advisory));
const matched = new Set();
const problems = [];
function check(where, advisories) {
  for (const found of advisories) {
    if (allowed.has(found.advisory)) {
      matched.add(found.advisory);
      continue;
    }
    problems.push(`${where}: ${found.package} (${found.severity}) ${found.advisory}: ${found.title}`);
  }
  return advisories.length;
}

const workspace = check('workspace', audit(repo));

// The package as a consumer installs it: a lockfile is enough for npm audit.
const root = await createRoot('audit');
let published;
try {
  const run = runIn(root, cleanEnv());
  const tarball = await packageTarball(root, run);
  await writeFile(`${root}/package.json`, JSON.stringify({ name: 'build-gates-audit-consumer', private: true }));
  run([npm, 'install', `./${tarball}`, '--package-lock-only', '--ignore-scripts', '--no-audit', '--no-fund']);
  published = check('build-gates as installed', audit(root, ['--omit=dev']));
} finally {
  await rm(root, { recursive: true, force: true });
}

for (const { advisory } of allowlist) {
  if (!matched.has(advisory)) problems.push(`audit-allowlist.json: ${advisory} no longer matches an advisory; remove it`);
}
assert.deepEqual(problems, [], `known vulnerabilities:\n${problems.join('\n')}\nUpdate the dependency, add an npm override, or accept the advisory in scripts/audit-allowlist.json with a reason.`);

const signatures = spawnSync(process.execPath, [npm, 'audit', 'signatures'], { cwd: repo, encoding: 'utf8' });
assert.equal(signatures.status, 0, `npm audit signatures failed:\n${signatures.stdout}${signatures.stderr}`);

const accepted = matched.size === 0 ? 'none accepted' : `${matched.size} accepted in audit-allowlist.json`;
console.log(`audit: no unaccepted advisories in the workspace (${workspace} found) or in build-gates as installed (${published} found); ${accepted}; registry signatures verified`);
