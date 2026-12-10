import { env } from 'build-gates/compile-time';

import { effectFeature } from './lib/effect.js';

if (env('E3')) {
  console.log(effectFeature());
}
