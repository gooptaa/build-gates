// What an optimizer removes once Build Gates has replaced each env() call.
import { env } from 'build-gates/compile-time';

import { pureFeature } from './pure-feature.js';
import { sideEffectFeature } from './side-effect-feature.js';

if (env('E3')) {
  console.log(pureFeature());
  console.log(sideEffectFeature());
  import('./lazy-feature.js').then(({ lazyFeature }) => console.log(lazyFeature()));
}

console.log(env('E3') ? 'E3 branch' : 'other branch');
