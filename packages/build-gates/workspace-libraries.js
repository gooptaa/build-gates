// build-gates doctor: whether a workspace library is built with a Build Gates
// plugin (ADR 0016, issue #61). Such a library's output has no env() call
// left: its branches are fixed to the target its own build chose, and an app
// built for another target that bundles it runs that target's code. The
// adapters fail on it when its stamp survives; this heuristic names the
// pattern before a build does. It reads files; it runs nothing.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative, sep } from 'node:path';

import { globToRegExp, stripJsonc } from './runner-inputs.js';

const toPosix = path => path.split(sep).join('/');
const readJson = file => {
  try {
    return JSON.parse(stripJsonc(readFileSync(file, 'utf8')));
  } catch {
    return undefined;
  }
};

/** A flow list's items, split on commas outside quotes and braces: 'a/{b,c}', d. */
function flowItems(text) {
  const items = [];
  let current = '';
  let quote;
  let depth = 0;
  for (const char of text) {
    if (quote) {
      if (char === quote) quote = undefined;
    } else if (char === '"' || char === "'") {
      quote = char;
    } else if (char === '{') {
      depth += 1;
    } else if (char === '}') {
      depth = Math.max(0, depth - 1);
    } else if (char === ',' && depth === 0) {
      items.push(current);
      current = '';
      continue;
    }
    current += char;
  }
  items.push(current);
  return items;
}

/** The `packages:` list of a pnpm-workspace.yaml, read line by line. */
function pnpmPackages(file) {
  const patterns = [];
  let inList = false;
  const unquote = item => item.trim().replace(/^(['"])(.*)\1$/, '$2');
  for (const line of readFileSync(file, 'utf8').split(/\r?\n/)) {
    // A flow-style list on one line: packages: [apps/*, 'libs/*']
    const inline = /^packages\s*:\s*\[(.*)\]\s*(?:#.*)?$/.exec(line);
    if (inline) {
      patterns.push(...flowItems(inline[1]).map(unquote).filter(Boolean));
    } else if (/^packages\s*:/.test(line)) {
      inList = true;
    } else if (inList && /^\s*-\s*/.test(line)) {
      patterns.push(unquote(line.replace(/^\s*-\s*/, '').replace(/\s+#.*$/, '')));
    } else if (inList && /^\S/.test(line)) {
      inList = false;
    }
  }
  return patterns;
}

/**
 * The workspace a directory roots: its package patterns, from npm, Yarn,
 * and Bun workspaces or pnpm-workspace.yaml, and whether it is an Nx
 * workspace, whose projects are the directories with a project.json.
 */
function workspaceAt(dir) {
  const patterns = [];
  const pkg = existsSync(join(dir, 'package.json')) ? readJson(join(dir, 'package.json')) : undefined;
  const workspaces = Array.isArray(pkg?.workspaces) ? pkg.workspaces : pkg?.workspaces?.packages;
  if (Array.isArray(workspaces)) patterns.push(...workspaces.filter(item => typeof item === 'string'));
  if (existsSync(join(dir, 'pnpm-workspace.yaml'))) patterns.push(...pnpmPackages(join(dir, 'pnpm-workspace.yaml')));
  const nx = existsSync(join(dir, 'nx.json'));
  return patterns.length > 0 || nx ? { root: dir, patterns, nx } : undefined;
}

/** Directories under `root`, skipping node_modules and dot directories, to a fixed depth. */
function directories(root, depth = 6) {
  const found = [];
  const walk = (dir, level) => {
    if (level > depth) return;
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (!entry.isDirectory() || entry.name === 'node_modules' || entry.name.startsWith('.')) continue;
      const path = join(dir, entry.name);
      found.push(path);
      walk(path, level + 1);
    }
  };
  walk(root, 1);
  return found;
}

const PLUGIN = /['"]build-gates\/(webpack|rollup|vite|esbuild)['"]/;
// Configs that run tests or lint compile in each run, for the run's target.
const notABuild = /^(build-gates|vitest|jest|eslint|playwright)\.config\./;

/** The build configs in a package's directory that use a Build Gates plugin. */
function pluginConfigs(dir) {
  let names;
  try {
    names = readdirSync(dir);
  } catch {
    return [];
  }
  return names.filter(name => /\.config\.[cm]?[jt]s$/.test(name) && !notABuild.test(name)).flatMap(name => {
    let text;
    try {
      text = readFileSync(join(dir, name), 'utf8');
    } catch {
      return [];
    }
    const match = PLUGIN.exec(text);
    return match ? [{ name, plugin: `build-gates/${match[1]}` }] : [];
  });
}

/**
 * The doctor check for the workspace above `cwd`, or undefined outside one.
 *
 * @param {string} cwd
 * @returns {{ status: string, detail: string } | undefined}
 */
export function checkWorkspaceLibraries(cwd) {
  let workspace;
  for (let dir = cwd; ; dir = dirname(dir)) {
    workspace = workspaceAt(dir);
    if (workspace || dirname(dir) === dir) break;
  }
  if (!workspace) return undefined;
  const { root, patterns, nx } = workspace;
  const include = patterns.filter(item => !item.startsWith('!')).map(item => globToRegExp(item.replace(/^\.\//, '').replace(/\/$/, '')));
  const exclude = patterns.filter(item => item.startsWith('!')).map(item => globToRegExp(item.slice(1).replace(/^\.\//, '').replace(/\/$/, '')));

  const packages = directories(root).flatMap(dir => {
    const rel = toPosix(relative(root, dir));
    const listed = include.some(pattern => pattern.test(rel)) && !exclude.some(pattern => pattern.test(rel));
    const pkg = existsSync(join(dir, 'package.json')) ? readJson(join(dir, 'package.json')) : undefined;
    const project = nx && existsSync(join(dir, 'project.json')) ? readJson(join(dir, 'project.json')) : undefined;
    if (!(listed && pkg) && !project) return [];
    const dependencies = new Set(['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies']
      .flatMap(field => Object.keys(pkg?.[field] ?? {})));
    return [{ rel, name: pkg?.name, dependencies, library: project?.projectType === 'library', configs: pluginConfigs(dir) }];
  });

  // The workspace root can be the app that depends on its libraries.
  const rootPackage = existsSync(join(root, 'package.json')) ? readJson(join(root, 'package.json')) : undefined;
  const consumers = [...packages, {
    rel: '(the workspace root)',
    dependencies: new Set(['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies']
      .flatMap(field => Object.keys(rootPackage?.[field] ?? {}))),
  }];
  const found = packages.filter(({ configs }) => configs.length > 0).flatMap(item => {
    const dependents = item.name ? consumers.filter(other => other !== item && other.dependencies.has(item.name)) : [];
    if (dependents.length === 0 && !item.library) return [];
    const why = dependents.length > 0
      ? `${dependents.map(({ rel }) => rel).join(', ')} ${dependents.length === 1 ? 'depends' : 'depend'} on it`
      : 'its Nx project is a library';
    const configs = item.configs.map(({ name, plugin }) => `${name} (${plugin})`).join(', ');
    return [`${item.rel} builds with a Build Gates plugin in ${configs}, and ${why}`];
  });
  if (found.length === 0) {
    return { status: 'ok', detail: `no library among ${packages.length} workspace ${packages.length === 1 ? 'package' : 'packages'} builds with a Build Gates plugin` };
  }
  return {
    status: 'warn',
    detail: [
      ...found,
      'A library built on its own has its branches fixed to one target. Compile it in each app instead: see',
      '"Compile libraries in the app" in the setup guide. A config that only runs tests is fine; this check',
      'reads file names and imports, so it can be wrong.',
    ].join('\n'),
  };
}
