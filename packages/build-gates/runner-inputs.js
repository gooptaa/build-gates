// build-gates doctor: whether a task runner's cache inputs cover the config
// and the files it imports (issue #62). Nx and Turborepo replay a task's
// output while its declared inputs are unchanged, so a config edit outside
// them restores a build compiled under the old config. This reads the runner's
// configuration files the way the setup guide describes them; it does not run
// the runner, and cannot see targets that plugins infer.
import { existsSync, readFileSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, sep } from 'node:path';

const TARGET_VARIABLE = 'BUILD_GATES_TARGET';

/** JSON with comments and trailing commas, which Nx and Turborepo both accept, as plain JSON. */
export function stripJsonc(text) {
  let out = '';
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    if (char === '"') {
      let end = index + 1;
      while (end < text.length && text[end] !== '"') end += text[end] === '\\' ? 2 : 1;
      out += text.slice(index, end + 1);
      index = end;
    } else if (char === '/' && text[index + 1] === '/') {
      while (index < text.length && text[index] !== '\n') index += 1;
      out += '\n';
    } else if (char === '/' && text[index + 1] === '*') {
      const end = text.indexOf('*/', index + 2);
      index = end < 0 ? text.length : end + 1;
      out += ' ';
    } else {
      out += char;
    }
  }
  // Drop a comma before a closing bracket, outside strings, in one pass: a
  // regular expression that looks past whitespace backtracks on long runs.
  let result = '';
  for (let index = 0; index < out.length; index += 1) {
    const char = out[index];
    if (char === '"') {
      let end = index + 1;
      while (end < out.length && out[end] !== '"') end += out[end] === '\\' ? 2 : 1;
      result += out.slice(index, end + 1);
      index = end;
    } else if (char === ',') {
      let next = index + 1;
      while (next < out.length && /\s/.test(out[next])) next += 1;
      if (out[next] !== '}' && out[next] !== ']') result += char;
    } else {
      result += char;
    }
  }
  return result;
}

const readJson = file => {
  let text;
  try {
    text = readFileSync(file, 'utf8');
  } catch {
    return undefined;
  }
  try {
    return JSON.parse(stripJsonc(text));
  } catch {
    return undefined;
  }
};

const toPosix = path => path.split(sep).join('/');

/** `path` relative to `dir` in posix form, or undefined when it is outside. */
function inside(dir, path) {
  const rel = relative(dir, path);
  if (rel === '' || rel.startsWith('..') || isAbsolute(rel)) return rel === '' ? '' : undefined;
  return toPosix(rel);
}

/** The nearest directory from `start` up to `stop` (inclusive) that `accept` returns true for. */
function findUp(start, accept, stop) {
  for (let dir = start; ; dir = dirname(dir)) {
    if (accept(dir)) return dir;
    if (dir === stop || dirname(dir) === dir) return undefined;
  }
}

const escaped = text => text.replace(/[.+^$()|[\]{}*?\\]/g, '\\$&');

/** The index of the bracket that closes the one at `open`, counting nested ones; -1 without one. */
function closing(glob, open, [left, right]) {
  let depth = 0;
  for (let index = open; index < glob.length; index += 1) {
    if (glob[index] === left) depth += 1;
    else if (glob[index] === right && (depth -= 1) === 0) return index;
  }
  return -1;
}

/** `text` split at each `separator` outside nested braces and parentheses. */
function alternatives(text, separator) {
  const parts = [''];
  let depth = 0;
  for (const char of text) {
    if (char === '{' || char === '(') depth += 1;
    else if (char === '}' || char === ')') depth -= 1;
    if (char === separator && depth === 0) parts.push('');
    else parts[parts.length - 1] += char;
  }
  return parts;
}

/** Whether a pattern holds `!(…)`, after a leading `!` that excludes what it matches. */
const hasNegatedGroup = pattern => pattern.replace(/^!(?!\()/, '').includes('!(');

function globSource(glob, extglob) {
  let source = '';
  for (let index = 0; index < glob.length; index += 1) {
    const char = glob[index];
    if (extglob && '+*?@!'.includes(char) && glob[index + 1] === '(') {
      const end = closing(glob, index + 1, '()');
      if (end > 0) {
        const group = alternatives(glob.slice(index + 2, end), '|').map(part => globSource(part, extglob)).join('|');
        // Nx does not read `!(…)` as a shell does, so it is any text here;
        // `covered` lets it exclude a file, never cover one.
        source += char === '!' ? '[^/]*' : `(?:${group})${char === '@' ? '' : char}`;
        index = end;
        continue;
      }
    }
    if (char === '*' && glob[index + 1] === '*') {
      index += 1;
      if (glob[index + 1] === '/') {
        index += 1;
        source += '(?:.*/)?';
      } else {
        source += '.*';
      }
    } else if (char === '*') {
      source += '[^/]*';
    } else if (char === '?') {
      source += '[^/]';
    } else if (char === '[') {
      // A `]` right after the opening, or after its negation, is a member.
      const negated = /[!^]/.test(glob[index + 1] ?? '');
      const start = index + (negated ? 2 : 1);
      const end = glob.indexOf(']', start + 1);
      const members = glob.slice(start, end).replace(/[\\\]^[]/g, '\\$&');
      let set;
      try {
        // Reversed ranges, such as [z-a], are errors here and match nothing.
        if (end > 0 && !members.includes('/')) set = new RegExp(`[${members}]`).source;
      } catch {
        // Read as literal text below.
      }
      if (set) {
        source += negated ? `(?!/)[^${set.slice(1)}` : set;
        index = end;
      } else {
        source += '\\[';
      }
    } else if (char === '{') {
      const end = closing(glob, index, '{}');
      if (end < 0) {
        source += '\\{';
      } else {
        source += `(?:${alternatives(glob.slice(index + 1, end), ',').map(part => globSource(part, extglob)).join('|')})`;
        index = end;
      }
    } else {
      source += escaped(char);
    }
  }
  return source;
}

/**
 * A glob, as Nx, Turborepo, git, and package managers write them, as a
 * regular expression over posix paths. `extglob` reads `+(a|b)`, `*(…)`,
 * `?(…)` and `@(…)`, as Nx does, and `!(…)` as any text; elsewhere they are
 * literal text.
 */
export function globToRegExp(glob, { extglob = false } = {}) {
  return new RegExp(`^${globSource(glob, extglob)}$`);
}

/**
 * Whether `file` (relative to the workspace root) is covered: some pattern
 * matches it, and no negated pattern excludes it, wherever it appears in
 * the list, as Nx's task hasher applies exclusions. Turborepo's are read the
 * same way.
 * Patterns are relative to the workspace root. One with `!(…)` does not count
 * as covering a file, since doctor cannot tell which files Nx matches with it.
 */
function covered(file, patterns, globs) {
  const test = pattern => globToRegExp(pattern.replace(/^\.?\//, ''), globs).test(file);
  const positive = pattern => !pattern.startsWith('!') && !(globs?.extglob && hasNegatedGroup(pattern));
  return patterns.some(pattern => positive(pattern) && test(pattern))
    && !patterns.some(pattern => pattern.startsWith('!') && test(pattern.slice(1)));
}

/**
 * Whether git ignores `file` (relative to `root`), from the .gitignore files
 * (and `extra` files, such as .nxignore) between `root` and the file. Both
 * runners leave ignored files out of what they hash by default. This follows
 * the common rules: comments, negation, a trailing slash for directories, and
 * a pattern with a slash anchored to its file's directory.
 */
function ignored(root, file, extra = []) {
  const parts = file.split('/');
  let result = false;
  for (let depth = 0; depth < parts.length; depth += 1) {
    const base = parts.slice(0, depth).join('/');
    for (const name of ['.gitignore', ...extra]) {
      let text;
      try {
        text = readFileSync(join(root, base, name), 'utf8');
      } catch {
        continue;
      }
      for (const raw of text.split(/\r?\n/)) {
        const line = raw.replace(/(?<!\\)\s+$/, '');
        if (!line || line.startsWith('#')) continue;
        const negated = line.startsWith('!');
        let pattern = negated ? line.slice(1) : line;
        const dirOnly = pattern.endsWith('/');
        if (dirOnly) pattern = pattern.slice(0, -1);
        const anchored = pattern.includes('/');
        const regex = globToRegExp(anchored ? pattern.replace(/^\//, '') : `**/${pattern}`);
        // The file itself, and each directory above it below this .gitignore.
        const rest = parts.slice(depth);
        for (let length = 1; length <= rest.length; length += 1) {
          const isDir = length < rest.length;
          if (dirOnly && !isDir) continue;
          if (regex.test(rest.slice(0, length).join('/'))) result = !negated;
        }
      }
    }
  }
  return result;
}

/** The files to cover: the config, and each file it loaded, with how it is used. */
function describeFiles(configFile, dependencies) {
  return dependencies.map(file => ({ file, role: file === configFile ? 'the config' : 'imported by the config' }));
}

// ---------------------------------------------------------------- Nx

function nxProject(cwd, root) {
  const dir = findUp(cwd, d => existsSync(join(d, 'project.json'))
    || Boolean(readJson(join(d, 'package.json'))?.nx), root);
  if (!dir) return undefined;
  // Nx merges a package.json `nx` key and project.json, project.json over it.
  const fromPackage = readJson(join(dir, 'package.json'))?.nx ?? {};
  const fromProject = readJson(join(dir, 'project.json')) ?? {};
  const targets = { ...fromPackage.targets };
  for (const [name, target] of Object.entries(fromProject.targets ?? {})) {
    targets[name] = { ...targets[name], ...target };
  }
  return {
    dir,
    project: {
      ...fromPackage, ...fromProject, targets,
      namedInputs: { ...fromPackage.namedInputs, ...fromProject.namedInputs },
    },
  };
}

/** Expand an Nx input list: named inputs recursively, into file patterns and env names. */
function expandNxInputs(inputs, namedInputs, seen = new Set()) {
  const files = [];
  const env = [];
  for (const input of inputs ?? []) {
    if (typeof input === 'string') {
      if (input.startsWith('^')) continue; // The inputs of dependencies.
      if (Object.hasOwn(namedInputs, input)) {
        if (seen.has(input)) continue;
        const expanded = expandNxInputs(namedInputs[input], namedInputs, new Set([...seen, input]));
        files.push(...expanded.files);
        env.push(...expanded.env);
      } else {
        files.push(input);
      }
    } else if (input && typeof input === 'object') {
      // Inputs of dependencies, or of other projects, do not cover this one.
      if (input.dependencies === true || input.projects !== undefined) continue;
      if (typeof input.env === 'string') env.push(input.env);
      if (typeof input.fileset === 'string') files.push(input.fileset);
      if (typeof input.input === 'string') {
        const expanded = expandNxInputs([input.input], namedInputs, seen);
        files.push(...expanded.files);
        env.push(...expanded.env);
      }
    }
  }
  return { files, env };
}

function checkNx(cwd, configFile, dependencies) {
  const root = findUp(cwd, dir => existsSync(join(dir, 'nx.json')));
  if (!root) return undefined;
  const nxJson = readJson(join(root, 'nx.json')) ?? {};
  const found = nxProject(cwd, root);
  if (!found) return { status: 'skip', detail: 'no project.json, or package.json with an nx key, above this directory' };
  const { dir, project } = found;
  const projectRoot = inside(root, dir) ?? '';
  const namedInputs = { default: ['{projectRoot}/**/*'], ...nxJson.namedInputs, ...project.namedInputs };
  const defaults = nxJson.targetDefaults ?? {};
  const substitute = pattern => {
    const negated = pattern.startsWith('!');
    const body = (negated ? pattern.slice(1) : pattern)
      .replaceAll('{projectRoot}', projectRoot).replaceAll('{workspaceRoot}', '').replace(/^\/+/, '');
    return (negated ? '!' : '') + body;
  };

  const tasks = Object.entries(project.targets ?? {}).map(([name, target]) => {
    // Nx applies the executor's defaults over the target name's.
    const fallback = (target?.executor && defaults[target.executor]) ?? defaults[name] ?? {};
    const inputs = target?.inputs ?? fallback.inputs ?? ['default', '^default'];
    return { name, cache: target?.cache ?? fallback.cache, ...expandNxInputs(inputs, namedInputs) };
  }).filter(({ env }) => env.includes(TARGET_VARIABLE));

  return report('Nx', tasks, root, describeFiles(configFile, dependencies), {
    globs: { extglob: true },
    patterns: task => task.files.map(substitute),
    // Nx hashes only the files in its project graph, which leaves out ignored files.
    excluded: rel => ignored(root, rel, ['.nxignore']),
    suggest: file => {
      const inProject = inside(dir, file);
      return inProject !== undefined ? `"{projectRoot}/${inProject}"` : `"{workspaceRoot}/${inside(root, file)}"`;
    },
    noTasks: `no target in ${inside(root, join(dir, 'project.json')) ?? 'project.json'} declares ` +
      `{ "env": "${TARGET_VARIABLE}" } as an input, so doctor cannot tell which targets build with Build Gates. ` +
      'A target that reads the target from the environment needs it as an input, or Nx restores another target\'s build',
  });
}

// ---------------------------------------------------------------- Turborepo

/** Whether an env list hashes the target variable: a pattern names it, and no `!` pattern removes it. */
function matchesEnv(patterns = []) {
  const test = pattern => pattern === TARGET_VARIABLE
    || (pattern.endsWith('*') && TARGET_VARIABLE.startsWith(pattern.slice(0, -1)));
  return patterns.some(pattern => !pattern.startsWith('!') && test(pattern))
    && !patterns.some(pattern => pattern.startsWith('!') && test(pattern.slice(1)));
}

function checkTurbo(cwd, configFile, dependencies) {
  const root = findUp(cwd, dir => {
    const turbo = readJson(join(dir, 'turbo.json'));
    return Boolean(turbo) && !turbo.extends;
  });
  if (!root) return undefined;
  const turbo = readJson(join(root, 'turbo.json'));
  const dir = findUp(cwd, d => existsSync(join(d, 'package.json')), root) ?? root;
  const pkg = readJson(join(dir, 'package.json')) ?? {};
  const name = dir === root ? '//' : pkg.name;
  const local = dir === root ? {} : (readJson(join(dir, 'turbo.json'))?.tasks ?? {});
  const packagePath = inside(root, dir) ?? '';
  const scripts = new Set(Object.keys(pkg.scripts ?? {}));

  // A package's task: `name#task` in the root config, else `task`, with the
  // package's own turbo.json over it. $TURBO_EXTENDS$ keeps the root's list.
  const taskNames = new Set(Object.keys(turbo.tasks ?? {}).concat(Object.keys(local))
    .map(key => (key.includes('#') ? (key.startsWith(`${name}#`) ? key.slice(name.length + 1) : undefined) : key))
    .filter(task => task && scripts.has(task)));
  const merge = (base = [], over) => {
    if (!over) return base;
    return over.includes('$TURBO_EXTENDS$') ? [...base, ...over.filter(item => item !== '$TURBO_EXTENDS$')] : over;
  };
  const tasks = [...taskNames].map(task => {
    const base = turbo.tasks?.[`${name}#${task}`] ?? turbo.tasks?.[task] ?? {};
    const over = local[task] ?? {};
    const inputs = over.inputs ? merge(base.inputs, over.inputs) : base.inputs;
    return {
      name: task,
      cache: over.cache ?? base.cache,
      env: merge(base.env, over.env),
      // An empty list, like none, means the default inputs.
      inputs: inputs?.length ? inputs : undefined,
    };
  }).filter(task => matchesEnv([...(turbo.globalEnv ?? []), ...(task.env ?? [])]));

  const inPackage = glob => (packagePath ? `${packagePath}/${glob}` : glob);
  return report('Turborepo', tasks, root, describeFiles(configFile, dependencies), {
    global: (turbo.globalDependencies ?? []).map(glob => glob.replace(/^\$TURBO_ROOT\$\//, '')),
    // Turborepo always hashes the package's package.json and turbo.json.
    always: rel => rel === inPackage('package.json') || rel === inPackage('turbo.json'),
    patterns: task => [
      // Structured inputs (startup, JIT, and dependency outputs) are not
      // files of this package, so they cover nothing here.
      ...(task.inputs ?? ['$TURBO_DEFAULT$']).filter(input => typeof input === 'string').map(input => {
        const negated = input.startsWith('!');
        const body = negated ? input.slice(1) : input;
        const glob = body === '$TURBO_DEFAULT$' ? inPackage('**')
          : body.startsWith('$TURBO_ROOT$/') ? body.slice('$TURBO_ROOT$/'.length) : inPackage(body);
        return (negated ? '!' : '') + glob;
      }),
    ],
    // $TURBO_DEFAULT$, and inputs left out, hash only the files git does not ignore.
    defaultsExclude: task => !task.inputs || task.inputs.includes('$TURBO_DEFAULT$'),
    excludedByDefault: rel => ignored(root, rel),
    defaultGlob: inPackage('**'),
    suggest: file => {
      const inPkg = inside(dir, file);
      return inPkg !== undefined ? `"${inPkg}"` : `"$TURBO_ROOT$/${inside(root, file)}"`;
    },
    noTasks: `no task for ${name} in turbo.json declares ${TARGET_VARIABLE} in its env, so doctor cannot tell ` +
      'which tasks build with Build Gates. A task that reads the target from the environment needs it there, ' +
      'or Turborepo restores another target\'s build',
  });
}

// ---------------------------------------------------------------- Report

/**
 * Whether the task's patterns cover `rel`. Turborepo's default inputs leave
 * out ignored files, so a file only the default glob covers is covered only
 * when git does not ignore it.
 */
function coveredBy(rel, list, task, { defaultsExclude, excludedByDefault, defaultGlob, globs, global = [], always = () => false }) {
  // Files the runner always hashes, and each separate input set, such as
  // Turborepo's globalDependencies, with its own exclusions.
  if (always(rel) || (global.length > 0 && covered(rel, global, globs))) return true;
  if (!covered(rel, list, globs)) return false;
  if (!defaultsExclude?.(task) || !excludedByDefault(rel)) return true;
  return covered(rel, list.filter(pattern => pattern !== defaultGlob), globs);
}

function report(runner, tasks, root, files, options) {
  const { patterns, suggest, noTasks, globs, excluded = () => false } = options;
  // `cache: false` always runs the task, so nothing stale can be restored.
  const uncached = tasks.filter(task => task.cache === false).map(task => task.name);
  if (tasks.length === 0) return { status: 'warn', detail: noTasks };
  tasks = tasks.filter(task => task.cache !== false);
  if (tasks.length === 0) {
    return { status: 'ok', detail: `${uncached.join(', ')}: cache is false, so ${runner} always runs it` };
  }
  const problems = [];
  for (const task of tasks) {
    const list = patterns(task);
    for (const { file, role } of files) {
      const rel = inside(root, file);
      if (rel === undefined) {
        problems.push(`${task.name}: ${toPosix(file)}, ${role}, is outside the workspace, so no ${runner} input can name it`);
      } else if (excluded(rel) || !coveredBy(rel, list, task, options)) {
        const unread = globs?.extglob && !excluded(rel) && list.some(hasNegatedGroup);
        problems.push(unread
          ? `${task.name}: doctor cannot tell whether an input with !(…) covers ${rel}, ${role}; add ${suggest(file)}`
          : `${task.name}: no input covers ${rel}, ${role}; add ${suggest(file)}`);
      }
    }
  }
  const names = tasks.map(task => task.name).join(', ');
  if (problems.length === 0) {
    return { status: 'ok', detail: `${names}: the inputs cover the config and the ${files.length - 1 === 1 ? 'file' : 'files'} it imports (${files.length - 1})` };
  }
  return {
    status: 'warn',
    detail: `${problems.join('\n')}\nAn edit there does not change the task's hash, so ${runner} restores a build compiled under the old config`,
  };
}

/**
 * The doctor checks for Nx and Turborepo, for the workspaces above `cwd`.
 *
 * @param {string} cwd
 * @param {string} configFile
 * @param {readonly string[]} dependencies The config and the local files it imports.
 * @returns {{ name: string, status: string, detail: string }[]}
 */
export function checkRunnerInputs(cwd, configFile, dependencies) {
  return [['nx inputs', checkNx], ['turborepo inputs', checkTurbo]]
    .map(([name, check]) => ({ name, result: check(cwd, configFile, dependencies) }))
    .filter(({ result }) => result)
    .map(({ name, result }) => ({ name, ...result }));
}
