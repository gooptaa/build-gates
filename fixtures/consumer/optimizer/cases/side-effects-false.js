import { env } from 'build-gates/compile-time';

import { flaggedFeature } from './lib/flagged/index.js';

if (env('E3')) {
  console.log(flaggedFeature());
}
