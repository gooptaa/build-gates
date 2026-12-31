// An optional ESLint plugin (ADR 0012). The compiler enforces correctness;
// these rules give the same feedback in an editor, and flag gates that nesting
// makes always true or always false, and values a bundler may not follow.
import { createRequire } from 'node:module';
import { extname } from 'node:path';

import {
  BuildGatesError, COMPILE_TIME_SPECIFIER, environmentsOf, findConfig, loadConfig, mentionsSpecifier, referencesCompileTime,
  supportedExtensions, transform, validateConfig,
} from '#core';

const { version } = createRequire(import.meta.url)('./package.json');
const docs = `https://github.com/gooptaa/build-gates/blob/v${version}/docs/guide/eslint.md`;

// Config is loaded once per process, as ESLint loads its own: restart the
// editor's ESLint server after changing it.
const configs = new Map();

/** The validated config for a lint run, as { config } or { error }. */
function resolveConfig(context) {
  const configFile = context.settings?.['build-gates']?.config;
  const key = `${context.cwd}\0${configFile ?? ''}`;
  if (!configs.has(key)) {
    try {
      const found = findConfig({ cwd: context.cwd, configFile });
      configs.set(key, { config: validateConfig(loadConfig(found), found.file) });
    } catch (error) {
      if (!(error instanceof BuildGatesError)) throw error;
      configs.set(key, { error });
    }
  }
  return configs.get(key);
}

const compileTimeImports = program => program.body.filter(node => node.type === 'ImportDeclaration'
  && node.source.value === COMPILE_TIME_SPECIFIER);

/** Every env() call with literal names, as { node, names }. */
function envCalls(context, program) {
  const calls = [];
  for (const declaration of compileTimeImports(program)) {
    for (const specifier of declaration.specifiers) {
      if (specifier.type !== 'ImportSpecifier') continue;
      const imported = specifier.imported.name ?? specifier.imported.value;
      if (imported !== 'env' || specifier.importKind === 'type') continue;
      for (const variable of context.sourceCode.getDeclaredVariables(specifier)) {
        for (const { identifier } of variable.references) {
          const call = identifier.parent;
          if (call?.type !== 'CallExpression' || call.callee !== identifier || call.arguments.length === 0) continue;
          const names = call.arguments.map(literalName);
          if (names.includes(undefined)) continue;
          calls.push({ node: call, names });
        }
      }
    }
  }
  return calls;
}

function literalName(node) {
  if (node.type === 'Literal' && typeof node.value === 'string') return node.value;
  if (node.type === 'TemplateLiteral' && node.expressions.length === 0) return node.quasis[0].value.cooked;
  return undefined;
}

const validGates = {
  meta: {
    type: 'problem',
    docs: { description: 'Report what the Build Gates compiler would reject (BG101 to BG104)', url: `${docs}#valid-gates` },
    schema: [],
    messages: { diagnostic: '[{{code}}] {{message}}' },
  },
  create(context) {
    return {
      Program(program) {
        const [declaration] = compileTimeImports(program);
        const text = context.sourceCode.text;
        const filename = context.physicalFilename;
        if (!supportedExtensions.includes(extname(filename))) return;
        if (!referencesCompileTime(text, filename)) return;
        const { config, error } = resolveConfig(context);
        const anchor = declaration ?? program.body[0] ?? program;
        if (error) {
          context.report({ node: anchor, messageId: 'diagnostic', data: { code: error.code, message: error.message.replace(/^\[\w+\] Build Gates: /, '') } });
          return;
        }
        try {
          // Every target compiles the same calls, so any one finds every problem.
          transform(text, {
            filename,
            resolution: { config, target: config.environments[0] },
            sourceMap: false,
          });
        } catch (failure) {
          if (!(failure instanceof BuildGatesError)) throw failure;
          for (const { code, message, line, column } of failure.diagnostics) {
            const loc = line === undefined ? anchor.loc : { line, column: column - 1 };
            context.report({ loc, messageId: 'diagnostic', data: { code, message } });
          }
        }
      },
    };
  },
};

/**
 * The targets in which an expression can be truthy (`truthy`) and falsy
 * (`falsy`). Both are supersets: an expression the analysis does not
 * understand can be either in every target, so the rules report only what
 * they can prove.
 */
function outcomes(node, gates, all) {
  const gate = gates.get(node);
  if (gate) return { truthy: gate, falsy: minus(all, gate) };
  if (node.type === 'UnaryExpression' && node.operator === '!') {
    const { truthy, falsy } = outcomes(node.argument, gates, all);
    return { truthy: falsy, falsy: truthy };
  }
  if (node.type === 'LogicalExpression' && node.operator !== '??') {
    const left = outcomes(node.left, gates, all);
    const right = outcomes(node.right, gates, all);
    return node.operator === '&&'
      ? { truthy: and(left.truthy, right.truthy), falsy: or(left.falsy, right.falsy) }
      : { truthy: or(left.truthy, right.truthy), falsy: and(left.falsy, right.falsy) };
  }
  if (node.type === 'TSNonNullExpression' || node.type === 'TSAsExpression' || node.type === 'TSSatisfiesExpression') {
    return outcomes(node.expression, gates, all);
  }
  return { truthy: all, falsy: all };
}

const and = (a, b) => new Set([...a].filter(name => b.has(name)));
const or = (a, b) => new Set([...a, ...b]);
const minus = (a, b) => new Set([...a].filter(name => !b.has(name)));

/** The targets whose builds can run `node`, from the conditions around it. */
function reachable(node, gates, all) {
  let targets = all;
  for (let child = node, parent = node.parent; parent; child = parent, parent = parent.parent) {
    let condition;
    let when;
    if ((parent.type === 'IfStatement' || parent.type === 'ConditionalExpression') && child !== parent.test) {
      condition = parent.test;
      when = child === parent.consequent ? 'truthy' : 'falsy';
    } else if (parent.type === 'LogicalExpression' && parent.operator !== '??' && child === parent.right) {
      condition = parent.left;
      when = parent.operator === '&&' ? 'truthy' : 'falsy';
    } else {
      continue;
    }
    targets = and(targets, outcomes(condition, gates, all)[when]);
  }
  return targets;
}

const list = names => [...names].map(name => JSON.stringify(name)).join(', ');

/** A rule that reports env() calls whose value nesting fixes. */
function nestingRule({ description, anchor, check, message }) {
  return {
    meta: {
      type: 'suggestion',
      docs: { description, url: `${docs}#${anchor}` },
      schema: [],
      messages: { gate: message },
    },
    create(context) {
      return {
        Program(program) {
          if (!mentionsSpecifier(context.sourceCode.text)) return;
          const { config } = resolveConfig(context);
          if (!config) return;
          const all = new Set(config.environments);
          // Each call as the environments it is true in: a group stands for
          // its environments (ADR 0013). Calls with an unknown name are left
          // to valid-gates.
          const gates = new Map();
          for (const { node, names } of envCalls(context, program)) {
            const expanded = names.map(name => environmentsOf(config, name));
            if (!expanded.includes(undefined)) gates.set(node, new Set(expanded.flat()));
          }
          for (const [node, environments] of gates) {
            const targets = reachable(node, gates, all);
            // Code that no target builds is reported where it became unreachable.
            if (targets.size === 0 || !check(environments, targets)) continue;
            context.report({
              node,
              messageId: 'gate',
              data: {
                call: context.sourceCode.getText(node),
                scope: targets.size === all.size ? 'every configured environment' : `only ${list(targets)}`,
              },
            });
          }
        },
      };
    },
  };
}

const noUnreachableGate = nestingRule({
  description: 'Disallow env() calls that are false in every build that can reach them',
  anchor: 'no-unreachable-gate',
  check: (names, targets) => and(names, targets).size === 0,
  message: '{{call}} is always false here: this code is built for {{scope}}.',
});

const noRedundantGate = nestingRule({
  description: 'Disallow env() calls that are true in every build that can reach them',
  anchor: 'no-redundant-gate',
  check: (names, targets) => minus(targets, names).size === 0,
  message: '{{call}} is always true here: this code is built for {{scope}}.',
});

const typeWrappers = new Set(['TSNonNullExpression', 'TSAsExpression', 'TSSatisfiesExpression']);
const tests = new Set(['IfStatement', 'ConditionalExpression', 'DoWhileStatement']);
const loops = new Set(['WhileStatement', 'ForStatement']);

const passesOn = node => typeWrappers.has(node.type) || node.type === 'LogicalExpression' || node.type === 'ConditionalExpression'
  || (node.type === 'UnaryExpression' && node.operator === '!');

/** Whether `node` is in the condition of a loop, whose body esbuild and Rollup keep when it never runs (issue #201). */
function decidesLoop(node) {
  for (let child = node, { parent } = node; ; child = parent, { parent } = parent) {
    if (loops.has(parent.type) && child === parent.test) return true;
    if (!passesOn(parent)) return false;
  }
}

/** Whether a condition uses the value of `node`, so that nothing passes it on. */
function decidesHere(node) {
  for (let child = node, { parent } = node; ; child = parent, { parent } = parent) {
    if (tests.has(parent.type) && child === parent.test) return true;
    // The left side decides whether the right side runs.
    if (parent.type === 'LogicalExpression' && parent.operator !== '??' && child === parent.left) return true;
    if (parent.type === 'ExpressionStatement') return true;
    if (!passesOn(parent)) return false;
  }
}

const noIndirectGate = {
  meta: {
    type: 'suggestion',
    docs: { description: 'Disallow passing the value of env() on, which can keep the gated code in the build', url: `${docs}#no-indirect-gate` },
    schema: [],
    messages: {
      indirect: '{{call}} is passed on instead of deciding here, so your bundler may keep the code that depends on it in every build. Use it in the condition itself.',
      loop: '{{call}} is the condition of a loop, and some bundlers keep the body of a loop that never runs. Put the loop in an if with the env() call.',
    },
  },
  create(context) {
    return {
      Program(program) {
        if (!mentionsSpecifier(context.sourceCode.text)) return;
        for (const { node } of envCalls(context, program)) {
          const messageId = decidesLoop(node) ? 'loop' : decidesHere(node) ? undefined : 'indirect';
          if (messageId) context.report({ node, messageId, data: { call: context.sourceCode.getText(node) } });
        }
      },
    };
  },
};

const plugin = {
  meta: { name: 'build-gates', version },
  rules: {
    'valid-gates': validGates,
    'no-unreachable-gate': noUnreachableGate,
    'no-redundant-gate': noRedundantGate,
    'no-indirect-gate': noIndirectGate,
  },
  configs: {},
};

plugin.configs.recommended = {
  name: 'build-gates/recommended',
  plugins: { 'build-gates': plugin },
  rules: {
    'build-gates/valid-gates': 'error',
    'build-gates/no-unreachable-gate': 'error',
    'build-gates/no-redundant-gate': 'warn',
  },
};

export default plugin;
