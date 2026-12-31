// A file's time is only as fine as the clock: Windows' moves in steps of up to
// 16 ms, so a file written twice within one looks unchanged unless its contents
// are compared too. Run the tests of what outputs record with such a clock.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const coarseClock = `data:text/javascript,${encodeURIComponent(`
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
const { statSync } = fs;
fs.statSync = (...args) => {
  const stats = statSync(...args);
  if (typeof stats?.mtimeMs === 'number') stats.mtimeMs = Math.floor(stats.mtimeMs / 1000) * 1000;
  return stats;
};
syncBuiltinESMExports();
`)}`;

test('outputs and their records, with file times in whole seconds', () => {
  // Without the variable of this test's own runner, which changes what a nested one prints.
  const { NODE_TEST_CONTEXT: _context, ...env } = process.env;
  const files = ['outputs.test.js', 'outputs-model.test.js'].map(name => fileURLToPath(new URL(name, import.meta.url)));
  const { status, stdout, stderr } = spawnSync(process.execPath, ['--import', coarseClock, '--test', '--test-reporter=tap', ...files], { encoding: 'utf8', env });
  assert.equal(status, 0, `${stdout}\n${stderr}`);
  assert.match(stdout, /^# pass [1-9]\d*$/m);
});
