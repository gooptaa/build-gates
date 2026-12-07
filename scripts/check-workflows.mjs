// Syntax-check every `run:` script in the GitHub workflows with `bash -n`.
// The release workflow's steps run only when a version tag is pushed, so a
// shell error there would otherwise surface mid-release, possibly after a
// version has been staged (ADR 0011).
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readdir, readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

const directory = fileURLToPath(new URL('../.github/workflows/', import.meta.url));

/**
 * The `run:` scripts of a workflow, as { line, script }. Handles the forms
 * these workflows use: `run: command` and the `run: |` block scalar.
 */
export function runScripts(text) {
  const lines = text.split('\n');
  const scripts = [];
  lines.forEach((line, index) => {
    const match = /^(\s*)(- )?run:\s*(.*)$/.exec(line);
    if (!match) return;
    const [, indent, dash, value] = match;
    if (!/^[|>][-+]?$/.test(value.trim())) {
      scripts.push({ line: index + 1, script: value });
      return;
    }
    const keyIndent = indent.length + (dash ? 2 : 0);
    const body = [];
    for (const next of lines.slice(index + 1)) {
      if (next.trim() !== '' && next.length - next.trimStart().length <= keyIndent) break;
      body.push(next);
    }
    const margin = Math.min(...body.filter(l => l.trim()).map(l => l.length - l.trimStart().length));
    scripts.push({ line: index + 1, script: body.map(l => l.slice(margin)).join('\n') });
  });
  return scripts;
}

export async function checkWorkflows() {
  const problems = [];
  let count = 0;
  for (const name of (await readdir(directory)).filter(file => /\.ya?ml$/.test(file))) {
    for (const { line, script } of runScripts(await readFile(`${directory}${name}`, 'utf8'))) {
      count += 1;
      // Expressions are substituted before the shell sees the script.
      const shell = script.replace(/\$\{\{[^}]*\}\}/g, 'EXPRESSION');
      const result = spawnSync('bash', ['-n'], { input: shell, encoding: 'utf8' });
      if (result.status !== 0) problems.push(`${name}:${line}: ${result.stderr.trim()}`);
    }
  }
  assert.deepEqual(problems, [], `workflow scripts with shell syntax errors:\n${problems.join('\n')}`);
  return count;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  console.log(`workflows: ${await checkWorkflows()} run scripts pass bash -n`);
}
