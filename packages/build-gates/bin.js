#!/usr/bin/env node
// The build-gates command's entry point. An unsupported Node can fail to load
// cli.js, with an error that names a missing Node API (issue #143), so say what
// is wrong instead. A Node outside the range that loads it still runs it.
import { unsupportedNodeHint } from './vendor/core/src/node-version.js';

try {
  await import('./cli.js');
} catch (error) {
  const hint = unsupportedNodeHint();
  if (hint === undefined) console.error(error);
  else console.error(`build-gates: ${error.message}\n${hint}`);
  // Not 1, which means that a check found a problem.
  process.exitCode = 2;
}
