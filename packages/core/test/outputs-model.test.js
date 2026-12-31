// A model-based test of the manifest (issue #167). It generates sequences of
// builds into one directory, by two processes and by tools without Build Gates,
// and keeps its own account of what each file on disk really holds. After every
// step, an app that bundles any of the files is checked:
//
// - Never accepted: a file compiled for another target.
// - Never rejected: a file compiled for the app's target, or without gates.
//
// The files hold no stamp comment, so the manifest alone has to say. What it is
// known to get wrong is in `limits` by name, so that anything else fails here.
// A failure prints the shortest sequence it found and the seed that repeats it:
// MODEL_SEED=<seed> MODEL_RUNS=1 node --test packages/core/test/outputs-model.test.js
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, describe, test } from 'node:test';

// Each copy of the core has its own memory of what it built, as a process does.
registerHooks({
  resolve(specifier, context, next) {
    const resolved = next(specifier, context);
    const copy = /[?&]copy=\d$/.exec(context.parentURL ?? '')?.[0];
    return copy && specifier.startsWith('.') ? { ...resolved, url: resolved.url + copy } : resolved;
  },
});
const processes = [await import('../src/index.js?copy=1'), await import('../src/index.js?copy=2')];
const reader = await import('../src/index.js?copy=3');
assert.notEqual(processes[0].combineOutputs, processes[1].combineOutputs, 'the copies share state');

const root = realpathSync(mkdtempSync(join(tmpdir(), 'build-gates-model-')));
after(() => rmSync(root, { recursive: true, force: true }));
writeFileSync(join(root, 'build-gates.config.cjs'), "module.exports = { environments: ['QA', 'PROD'] };");
const targets = ['QA', 'PROD'];
const files = ['a.js', 'b.js', 'c.js'];
const resolutionsOf = core => Object.fromEntries(targets.map(target =>
  [target, core.resolveBuildGates({ cwd: root, env: {}, options: { target } })]));
const resolutions = processes.map(resolutionsOf);
const apps = resolutionsOf(reader);

/** A seeded generator (mulberry32), so that a failure can be repeated. */
function random(seed) {
  let state = seed >>> 0;
  const next = () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), state | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const pick = list => list[Math.floor(next() * list.length)];
  return { pick, chance: share => next() < share };
}

const oneBuild = ({ pick, chance }) => ({
  target: pick(targets), names: files.filter(() => chance(0.5)).concat(pick(files)).filter((name, i, all) => all.indexOf(name) === i),
  gated: chance(0.75),
});

const kinds = {
  // Webpack, Rspack, Rollup, Vite and esbuild write their own files.
  build: r => oneBuild(r),
  'clean build': r => oneBuild(r),
  // Two builds at once in one process, such as two formats, that finish in either order.
  'overlapping builds': r => ({ builds: [oneBuild(r), oneBuild(r)], order: r.pick(['first', 'second']) }),
  // It generated its manifest, and wrote nothing.
  'failed build': r => oneBuild(r),
  // esbuild with `write: false`: the caller writes the files, as tsup does.
  'caller build': r => ({ ...oneBuild(r), context: r.pick([0, 1, 2]) }),
  'altered caller build': r => ({ ...oneBuild(r), context: r.pick([0, 1, 2]) }),
  'unwritten caller build': r => ({ ...oneBuild(r), context: r.pick([0, 1, 2]) }),
  // A tool without Build Gates.
  'other tool writes': r => ({ names: [r.pick(files)] }),
  'other tool deletes': r => ({ names: [r.pick(files)] }),
};

function sequence(seed, { use, processes: count }) {
  const r = random(seed);
  return Array.from({ length: r.pick([2, 3, 4, 5, 6]) }, () => {
    const kind = r.pick(use);
    return { kind, process: r.pick([0, 1].slice(0, count)), ...kinds[kind](r) };
  });
}

let directories = 0;

/** Run the steps, and return the first file accepted wrongly, or else the first rejected wrongly, if any. */
function run(steps) {
  const directory = join(root, `run${directories++}`);
  const file = join(directory, 'build-gates.json');
  // What each file holds: a target's code, or `plain`.
  const truth = new Map();
  const contexts = [0, 1].map(() => [{}, {}, {}]);
  let writes = 0;
  mkdirSync(directory);
  // Every write has its own size, as a file system's clock can be too coarse to tell two apart.
  const contentOf = holds => `${holds}${'.'.repeat(++writes)}`;
  const write = (name, holds, content = contentOf(holds)) => { writeFileSync(join(directory, name), content); truth.set(name, holds); };
  const clean = () => { rmSync(directory, { recursive: true }); mkdirSync(directory); truth.clear(); };
  const outputsOf = ({ names, gated }) => ({ compiled: gated ? names : [], other: gated ? [] : names });
  const holds = ({ target, gated }) => (gated ? target : 'plain');

  const start = (core, resolution, build) => {
    const began = core.beginOutputs(file);
    const source = core.serializeManifest(core.createManifest(resolution, core.combineOutputs(file, resolution, outputsOf(build))));
    return {
      write: () => { for (const name of build.names) write(name, holds(build)); writeFileSync(file, source); },
      settle: () => core.settleOutputs(file, source, { ...outputsOf(build), began }),
    };
  };

  const perform = {
    build(step, core, resolution) { const build = start(core, resolution(step), step); build.write(); build.settle(); },
    'clean build'(step, core, resolution) { clean(); perform.build(step, core, resolution); },
    'overlapping builds'({ builds, order }, core, resolution) {
      const [first, second] = builds.map(build => start(core, resolution(build), build));
      first.write();
      second.write();
      for (const build of order === 'first' ? [first, second] : [second, first]) build.settle();
    },
    'failed build'(step, core, resolution) { start(core, resolution(step), step); },
    'caller build'(step, core, resolution, { altered = false, written = true } = {}) {
      const contents = new Map(step.names.map(name => [name, Buffer.from(contentOf(holds(step)))]));
      const manifest = core.createManifest(resolution(step));
      const promise = { build: contexts[step.process][step.context], manifest, contents };
      const source = core.serializeManifest(core.createManifest(resolution(step),
        core.combineOutputs(file, resolution(step), { ...outputsOf(step), promise })));
      if (!written) return;
      for (const [name, content] of contents) write(name, holds(step), `${content}${altered ? `// ${++writes}` : ''}`);
      writeFileSync(file, source);
    },
    'altered caller build': (step, core, resolution) => perform['caller build'](step, core, resolution, { altered: true }),
    'unwritten caller build': (step, core, resolution) => perform['caller build'](step, core, resolution, { written: false }),
    'other tool writes'({ names }) { for (const name of names) write(name, 'plain'); },
    'other tool deletes'({ names }) { for (const name of names) { rmSync(join(directory, name), { force: true }); truth.delete(name); } },
  };

  let rejected;
  try {
    for (const [index, step] of steps.entries()) {
      perform[step.kind](step, processes[step.process], ({ target }) => resolutions[step.process][target]);
      if (!existsSync(file)) continue;
      const checks = targets.map(target => [target, reader.createProvenanceCheck(apps[target])]);
      for (const [name, content] of truth) {
        for (const [target, check] of checks) {
          const accepted = check(join(directory, name), 'export {};')?.code === undefined;
          if (accepted && content !== 'plain' && content !== target) return { kind: 'accepted', index, name, content, target };
          if (!accepted && (content === 'plain' || content === target)) rejected ??= { kind: 'rejected', index, name, content, target };
        }
      }
    }
    return rejected;
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

/** Remove steps while the same kind of problem remains. */
function shrink(steps, wrong) {
  for (let i = 0; i < steps.length; i++) {
    const fewer = steps.filter((_, index) => index !== i);
    const still = run(fewer);
    if (still?.kind === wrong.kind) return shrink(fewer, still);
  }
  return { steps, wrong };
}

const describeStep = ({ kind, process, builds, order, target, names, gated, context }) => {
  const one = build => `${build.names.join('+')} ${build.gated ? `for ${build.target}` : `without gates, for ${build.target}`}`;
  return `process ${process}: ${kind} ${builds ? `${builds.map(one).join(' and ')}, ${order} settles first`
    : target ? one({ target, names, gated }) : names.join('+')}${context === undefined ? '' : ` (context ${context})`}`;
};

/**
 * Files that are rejected although they are right, because nothing on disk says
 * which build wrote them. A clean build records them correctly. No file may be
 * accepted wrongly, so there is no such list for that.
 */
const limits = {
  'two builds at once wrote it': ({ steps, wrong }) =>
    steps.some(({ builds = [] }) => builds.filter(({ names }) => names.includes(wrong.name)).length === 2),
  // Issue #180: a caller can still write what an earlier result promised.
  'a caller was to write it, and so did something else': ({ steps, wrong }) =>
    steps.some(({ context, names }) => context !== undefined && names.includes(wrong.name)) &&
    steps.flatMap(({ builds, names }) => (builds ? builds.flatMap(build => build.names) : names)).filter(name => name === wrong.name).length > 1,
  // The manifest can be the caller's or the other process's: they are the same
  // text. If it is the caller's, written late, the older record is still right,
  // and a build without it could take the file for another target's.
  'another process wrote the manifest that a caller was to write': ({ steps, wrong }) =>
    wrong.content === 'plain' && steps.some((caller, index) => caller.context !== undefined && steps.slice(index + 1).some(step =>
      step.process !== caller.process && step.target === caller.target && !step.gated && step.names?.includes(wrong.name))),
  'a tool without Build Gates replaced it': ({ steps, wrong }) =>
    wrong.content === 'plain' && steps.some(({ kind, names }) => kind === 'other tool writes' && names.includes(wrong.name)),
};

const runs = Number(process.env.MODEL_RUNS ?? 150);
const seed = Number(process.env.MODEL_SEED ?? 1);

function explore(name, { known = [], ...profile }) {
  test(name, () => {
    for (let i = 0; i < runs; i++) {
      const steps = sequence(seed + i, profile);
      const wrong = run(steps);
      if (!wrong) continue;
      const found = shrink(steps, wrong);
      if (found.wrong.kind === 'rejected' && known.some(limit => limits[limit](found))) continue;
      const { name: file, content, target, kind } = found.wrong;
      assert.fail(`seed ${seed + i}: ${file} holds ${content === 'plain' ? 'no gated code' : `code for ${content}`}, and an app for ${target} ${kind} it, after\n  ` +
        found.steps.map(describeStep).join('\n  '));
    }
  });
}

describe('the manifest over sequences of builds (#167)', () => {
  const host = ['build', 'build', 'clean build', 'failed build', 'other tool deletes'];
  const [overlap, caller, same, tool] = Object.keys(limits);
  const callers = [...host, 'caller build', 'caller build', 'unwritten caller build'];
  explore('hosts in one process', { use: host, processes: 1 });
  explore('hosts in two processes', { use: host, processes: 2 });
  explore('hosts and builds that overlap', { use: [...host, 'overlapping builds'], processes: 1, known: [overlap] });
  explore('callers in one process', { use: callers, processes: 1, known: [caller] });
  explore('callers in two processes', { use: callers, processes: 2, known: [caller, same] });
  explore('everything', { use: Object.keys(kinds), processes: 2, known: [overlap, caller, same, tool] });
});
