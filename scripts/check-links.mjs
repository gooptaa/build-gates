// Fail on a link in a Markdown file to a file or a heading that isn't there.
// Links to this repository on GitHub count too, whatever branch they name.
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { dirname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';

const repo = fileURLToPath(new URL('../', import.meta.url));
const files = execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard', '*.md'], { cwd: repo, encoding: 'utf8' })
  .split('\n').filter(file => file && existsSync(join(repo, file)));

/** A Markdown file without its code blocks, which can hold anything. */
const prose = file => readFileSync(join(repo, file), 'utf8').replace(/^( *)(`{3,})[^\n]*\n[\s\S]*?^\1\2`*$/gm, '');

const anchorsByFile = new Map();
/** The anchors GitHub gives a file's headings. */
function anchorsOf(file) {
  if (!anchorsByFile.has(file)) {
    const seen = new Map();
    const anchors = new Set();
    for (const [, heading] of prose(file).matchAll(/^#{1,6} +(.+?) *#*$/gm)) {
      const text = heading.replace(/\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/[`*]/g, '').toLowerCase();
      const slug = text.replace(/[^\p{L}\p{N}\p{M}_ -]/gu, '').replaceAll(' ', '-');
      const count = seen.get(slug) ?? 0;
      seen.set(slug, count + 1);
      anchors.add(count === 0 ? slug : `${slug}-${count}`);
    }
    for (const [, id] of prose(file).matchAll(/<a (?:id|name)="([^"]+)"/g)) anchors.add(id);
    anchorsByFile.set(file, anchors);
  }
  return anchorsByFile.get(file);
}

const problems = [];
let count = 0;
for (const file of files) {
  for (const [, link] of prose(file).matchAll(/\]\(([^)\s]+)\)/g)) {
    const [address, anchor] = link.split('#');
    const own = /^https:\/\/github\.com\/gooptaa\/build-gates\/(?:blob|tree)\/main\/(.+)$/.exec(address)?.[1];
    if (/^[a-z]+:/.test(address) && !own) continue;
    count += 1;
    const path = own ?? (address === '' ? file : normalize(join(dirname(file), decodeURIComponent(address))).replaceAll('\\', '/'));
    if (!existsSync(join(repo, path))) problems.push(`${file}: ${link}: no such file`);
    else if (anchor && path.endsWith('.md') && !anchorsOf(path).has(anchor)) problems.push(`${file}: ${link}: no such heading`);
  }
}
assert.deepEqual(problems, [], `links that lead nowhere:\n${problems.join('\n')}`);
console.log(`links: ${count} links between the ${files.length} Markdown files lead somewhere`);
