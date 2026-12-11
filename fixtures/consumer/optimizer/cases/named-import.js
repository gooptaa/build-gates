import { env } from 'build-gates/compile-time';

import { namedFeature } from './lib/named.js';

if (env('E3')) {
  console.log(namedFeature());
}
