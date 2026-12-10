import { env } from 'build-gates/compile-time';

import { barrelFeature, sharedFeature } from './lib/barrel/index.js';

console.log(sharedFeature());
if (env('E3')) {
  console.log(barrelFeature());
}
